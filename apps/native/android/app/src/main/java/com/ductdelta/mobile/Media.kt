package com.ductdelta.mobile

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import androidx.exifinterface.media.ExifInterface
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.*
import java.io.ByteArrayOutputStream
import java.io.File

// Only touch the native app's throwaway captures. Persistent evidence and
// files awaiting an earlier-version import are in separate directories.
fun cleanCaptureCache(context:Context) {
    val cache = context.cacheDir
    val stale = System.currentTimeMillis() - 86_400_000L
    for ((dir,ext) in listOf(cache to "m4a",File(cache,"capture") to "jpg")) {
        dir.listFiles()?.forEach { file ->
            if (file.isFile && file.extension == ext && file.lastModified() < stale &&
                runCatching { java.util.UUID.fromString(file.nameWithoutExtension) }.isSuccess) file.delete()
        }
    }
}

private fun decoded(read:(BitmapFactory.Options) -> Bitmap?):Bitmap {
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    read(options)
    require(options.outWidth > 0 && options.outHeight > 0)
    options.inSampleSize = imageSample(options.outWidth,options.outHeight)
    options.inJustDecodeBounds = false
    return checkNotNull(read(options))
}

private fun encode(context:Context,uri:Uri):ByteArray {
    val resolver = context.contentResolver
    val source = decoded { options -> resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it,null,options) } }
    val (flipped,degrees) = runCatching {
        resolver.openInputStream(uri)?.use { stream ->
            val exif = ExifInterface(stream)
            exif.isFlipped to exif.rotationDegrees
        }
    }.getOrNull() ?: (false to 0)
    val scale = photoScale(source.width,source.height)
    val matrix = Matrix().apply {
        setScale(if (flipped) -scale else scale,scale)
        postRotate(degrees.toFloat())
    }
    val result = Bitmap.createBitmap(source,0,0,source.width,source.height,matrix,true)
    if (result !== source) source.recycle()
    return try {
        ByteArrayOutputStream().use {
            check(result.compress(Bitmap.CompressFormat.JPEG,85,it))
            it.toByteArray()
        }
    } finally { result.recycle() }
}

@Composable fun FieldModel.Photo(onPhoto: (ByteArray) -> Unit) {
    val context = LocalContext.current
    val filename = rememberSaveable { uuid7() + ".jpg" }
    val file = remember(filename) { File(context.cacheDir,"capture/$filename") }
    var loading by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    var preview by remember { mutableStateOf<ByteArray?>(null) }
    fun select(uri: Uri) {
        loading = true
        scope.launch {
            try { preview = withContext(Dispatchers.IO) { encode(context,uri) } }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) { error = "Couldn’t open the photo. Choose another or type the details." }
            finally { file.delete(); loading = false }
        }
    }
    val camera = rememberLauncherForActivityResult(TakePicture()) { if (it) select(Uri.fromFile(file)) else file.delete() }
    val picker = rememberLauncherForActivityResult(PickVisualMedia()) { it?.let { uri -> select(uri) } }
    if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
    else if (preview == null) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.weight(1f)) { Action("Take photo", false) {
                runCatching {
                    file.parentFile?.mkdirs()
                    camera.launch(FileProvider.getUriForFile(context,context.packageName + ".files",file))
                }.onFailure { error = "No camera available. Choose a saved photo or type the details." }
            } }
            Box(Modifier.weight(1f)) { Action("Choose photo", false) {
                runCatching { picker.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly)) }
                    .onFailure { error = "No photo picker available. You can type the details." }
            } }
        }
    } else {
        val bytes = preview ?: return
        val image = remember(bytes) { BitmapFactory.decodeByteArray(bytes,0,bytes.size).asImageBitmap() }
        Image(image,"Review photo",Modifier.fillMaxWidth().heightIn(max = 320.dp).clip(rounded))
        Action("Use photo",enabled = !busy) { onPhoto(bytes); preview = null }
        Action("Discard photo", false) { preview = null }
    }
}

@Composable fun FieldModel.MediaImage(id: String, address: String,manual:Boolean = false,local:Boolean = false,queued:Record? = null) {
    var bitmap by remember(id,address) { mutableStateOf<ImageBitmap?>(null) }
    var failed by remember(id,address) { mutableStateOf(false) }
    var zoom by remember(id,address) { mutableStateOf(false) }
    LaunchedEffect(id,address) {
        bitmap = null
        failed = false
        try {
            val bytes = when {
                local -> checkNotNull(workspace.stagedMedia(id))
                queued != null -> checkNotNull(workspace.capture(queued))
                manual -> workspace.manuals.image(id,address,workspace)
                else -> workspace.image(address)
            }
            bitmap = withContext(Dispatchers.Default) { decoded { options -> BitmapFactory.decodeByteArray(bytes,0,bytes.size,options) }.asImageBitmap() }
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { failed = true }
    }
    val picture = bitmap
    if (picture == null) {
        if (failed) Copy("Image unavailable. Reconnect and refresh.") else LinearProgressIndicator()
        return
    }
    Image(picture,"Open full image",Modifier.fillMaxWidth().heightIn(max = 420.dp).clip(rounded).clickable { zoom = true })
    if (zoom) Dialog({ zoom = false },properties = viewerProperties) {
        PhotoViewer(picture) { zoom = false }
    }
}

@Composable private fun PhotoViewer(picture:ImageBitmap,close:()->Unit) {
    var viewport by remember { mutableStateOf(IntSize.Zero) }
        var scale by remember(viewport) { mutableFloatStateOf(1f) }
        var offset by remember(viewport) { mutableStateOf(Offset.Zero) }
        fun adjust(next:Float,pan:Offset = Offset.Zero,anchor:Offset = Offset.Zero) {
            val zoom = next.coerceIn(1f,6f)
            val x = photoPanLimit(picture.width,picture.height,viewport.width,viewport.height,zoom)
            val y = photoPanLimit(picture.height,picture.width,viewport.height,viewport.width,zoom)
            val shifted = (offset - anchor) * (zoom / scale) + anchor + pan
            offset = Offset(shifted.x.coerceIn(-x,x),shifted.y.coerceIn(-y,y))
            scale = zoom
        }
        Column(Modifier.fillMaxSize().background(Navy)) {
            Row(Modifier.fillMaxWidth(),verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton({ adjust(1f) }) { Copy("Reset",White,16,true) }
                TextButton({ adjust(scale/1.5f) },Modifier.semantics { contentDescription = "Zoom out" }) { Copy("−",White,23,true) }
                TextButton({ adjust(scale*1.5f) },Modifier.semantics { contentDescription = "Zoom in" }) { Copy("+",White,23,true) }
                TextButton(close) { Copy("Done",White,16,true) }
            }
            Box(Modifier.fillMaxWidth().weight(1f).clipToBounds()
                .onSizeChanged { viewport = it }
                .pointerInput(viewport) {
                    detectTapGestures(onDoubleTap = { point ->
                        adjust(if (scale > 1f) 1f else 2.5f,anchor = point - Offset(size.width/2f,size.height/2f))
                    })
                }
                .pointerInput(viewport) {
                    detectTransformGestures { point,pan,zoom,_ ->
                        adjust(scale*zoom,pan,point - Offset(size.width/2f,size.height/2f))
                    }
                }) {
                Image(picture,"Pinch or double tap to zoom",Modifier.fillMaxSize().graphicsLayer {
                    scaleX = scale
                    scaleY = scale
                    translationX = offset.x
                    translationY = offset.y
                })
            }
        }
}

private val viewerProperties = DialogProperties(usePlatformDefaultWidth = false)

@Composable fun FieldModel.EvidenceViewer(source:PhotoGallery,close:()->Unit) {
    var selection by remember(source) { mutableStateOf(source) }
    val entry = selection.entries[selection.index]
    Dialog(close,properties = viewerProperties) {
        Column(Modifier.fillMaxSize().background(Navy).safeDrawingPadding()) {
            Box(Modifier.weight(1f).fillMaxWidth()) {
                key(entry.address) { EvidencePage(entry,close) }
            }
            Row(Modifier.fillMaxWidth().padding(8.dp),verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween) {
                if (selection.entries.size > 1) TextButton({
                    selection = selection.copy(index = selection.index - 1)
                },enabled = selection.index > 0) {
                    Copy("Previous",if (selection.index > 0) White else Muted,15,true)
                }
                Copy(selection.label,White,16,true,Modifier.weight(1f))
                if (selection.entries.size > 1) TextButton({
                    selection = selection.copy(index = selection.index + 1)
                },enabled = selection.index < selection.entries.lastIndex) {
                    Copy("Next",if (selection.index < selection.entries.lastIndex) White else Muted,15,true)
                }
            }
        }
    }
}

@Composable private fun FieldModel.EvidencePage(entry:PhotoEntry,close:()->Unit) {
    var image by remember { mutableStateOf<ImageBitmap?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var failure by remember { mutableStateOf("") }
    var wait by remember { mutableIntStateOf(0) }
    LaunchedEffect(attempt) {
        try {
            val row = workspace.queue.firstOrNull { it.id == entry.change }
            val bytes = if (row == null) workspace.image(entry.address)
                else workspace.capture(row) ?: throw ServiceError(0,"This local photo is unavailable.")
            image = withContext(Dispatchers.Default) {
                decoded { options -> BitmapFactory.decodeByteArray(bytes,0,bytes.size,options) }.asImageBitmap()
            }
        } catch (e:CancellationException) { throw e }
        catch (e:Exception) {
            wait = (e as? ServiceError)?.retryAfter ?: 0
            failure = when {
                wait > 0 -> "The service asked us to wait."
                e is ServiceError -> e.message.orEmpty()
                e is java.io.IOException -> "Connect to the internet to open this photo."
                else -> "Couldn’t open this photo."
            }
            val until = java.time.Instant.now().epochSecond + wait
            while (wait > 0) {
                delay(1000)
                wait = (until - java.time.Instant.now().epochSecond).coerceIn(0L,Int.MAX_VALUE.toLong()).toInt()
            }
        }
    }
    val picture = image
    if (picture != null) PhotoViewer(picture,close)
    else Column(Modifier.fillMaxSize().padding(16.dp),verticalArrangement = Arrangement.spacedBy(16.dp)) {
        TextButton(close,Modifier.align(androidx.compose.ui.Alignment.End)) { Copy("Done",White,16,true) }
        Spacer(Modifier.weight(1f))
        if (failure.isEmpty()) LinearProgressIndicator(Modifier.fillMaxWidth())
        else {
            Copy(failure,White)
            Action(if (wait > 0) "Retry in $wait s" else "Try again",false,enabled = wait == 0) { failure = ""; attempt++ }
        }
        Spacer(Modifier.weight(1f))
    }
}
