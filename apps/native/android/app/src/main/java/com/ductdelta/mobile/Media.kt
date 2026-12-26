package com.ductdelta.mobile

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import androidx.exifinterface.media.ExifInterface
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import androidx.lifecycle.*
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.*
import java.io.ByteArrayOutputStream
import java.io.File

private fun encode(context: Context, uri: Uri): ByteArray {
    val resolver = context.contentResolver
    val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true; inSampleSize = 1 }
    resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it,null,opts) }
    require(opts.outWidth > 0 && opts.outHeight > 0)
    opts.inJustDecodeBounds = false
    while (maxOf(opts.outWidth,opts.outHeight)/opts.inSampleSize > 2200) opts.inSampleSize *= 2
    val bitmap = requireNotNull(resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it,null,opts) })
    val degrees = runCatching { resolver.openInputStream(uri)?.use { when (ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION,1)) { 6 -> 90; 8 -> 270; 3 -> 180; else -> 0 } } }.getOrNull() ?: 0
    val rotated = Bitmap.createBitmap(bitmap,0,0,bitmap.width,bitmap.height,Matrix().apply { postRotate(degrees.toFloat()) },true)
    return ByteArrayOutputStream().use {
        check(rotated.compress(Bitmap.CompressFormat.JPEG,88,it))
        it.toByteArray()
    }
}

@Composable fun FieldModel.Photo(onPhoto: (ByteArray) -> Unit) {
    val context = LocalContext.current
    val file = remember { File(context.cacheDir,"capture/${uuid7()}.jpg") }
    val scope = rememberCoroutineScope()
    var preview by remember { mutableStateOf<ByteArray?>(null) }
    fun select(uri: Uri) {
        scope.launch {
            try { preview = withContext(Dispatchers.IO) { encode(context,uri) } }
            catch (_: Exception) { error = "Couldn’t open the photo. Choose another or type the details." }
            finally { file.delete() }
        }
    }
    val camera = rememberLauncherForActivityResult(TakePicture()) { if (it) select(Uri.fromFile(file)) else file.delete() }
    val picker = rememberLauncherForActivityResult(PickVisualMedia()) { it?.let { uri -> select(uri) } }
    if (preview == null) {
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

@Composable fun FieldModel.Voice(onRecord: (ByteArray,Int) -> Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val file = remember { File(context.cacheDir,"${uuid7()}.m4a") }
    var audio by remember { mutableStateOf<MediaRecorder?>(null) }
    var started by remember { mutableLongStateOf(0L) }
    fun end(send: Boolean) {
        val device = audio ?: return
        audio = null
        val duration = (SystemClock.elapsedRealtime()-started).toInt()
        val ok = runCatching { device.stop() }.isSuccess
        device.release()
        if (send) {
            if (ok && duration >= 500 && file.isFile) onRecord(file.readBytes(),duration)
            else error = "Recording too short. Try again or type your note."
        }
        file.delete()
    }
    fun begin() {
        @Suppress("DEPRECATION")
        val device = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else MediaRecorder()
        try {
            device.setAudioSource(MediaRecorder.AudioSource.MIC)
            device.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            device.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            device.setAudioSamplingRate(44100)
            device.setAudioEncodingBitRate(64000)
            device.setOutputFile(file.absolutePath)
            device.prepare()
            device.start()
            audio = device
            started = SystemClock.elapsedRealtime()
        } catch (_: Exception) {
            device.release()
            file.delete()
            error = "Microphone unavailable. You can type instead."
        }
    }
    val permission = rememberLauncherForActivityResult(RequestPermission()) {
        if (it) begin() else error = "Microphone permission denied. Type instead or enable it in Settings."
    }
    DisposableEffect(owner) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_STOP) end(false) }
        owner.lifecycle.addObserver(observer)
        onDispose { owner.lifecycle.removeObserver(observer); end(false) }
    }
    LaunchedEffect(audio) { if (audio != null) { delay(59000); end(true) } }
    if (audio != null) {
        Alert("Recording · Up to 59 seconds")
        Action("Stop and send", enabled = !busy) { end(true) }
        Action("Cancel recording",false) { end(false) }
    } else Action("Record voice",false) {
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) begin()
        else permission.launch(Manifest.permission.RECORD_AUDIO)
    }
}

@Composable fun FieldModel.MediaImage(id: String, address: String) {
    var bitmap by remember(id) { mutableStateOf<ImageBitmap?>(null) }
    var failed by remember(id) { mutableStateOf(false) }
    var zoom by remember { mutableStateOf(false) }
    LaunchedEffect(id,address) {
        try {
            val bytes = workspace.image(id,address,save = route.page != Page.EVIDENCE)
            bitmap = withContext(Dispatchers.Default) { BitmapFactory.decodeByteArray(bytes,0,bytes.size).asImageBitmap() }
        } catch (_: Exception) { failed = true }
    }
    val picture = bitmap
    if (picture == null) {
        if (failed) Copy("Image unavailable. Reconnect and refresh.") else LinearProgressIndicator()
        return
    }
    Image(picture,"Open full image",Modifier.fillMaxWidth().heightIn(max = 420.dp).clip(rounded).clickable { zoom = true })
    if (zoom) Dialog({ zoom = false },properties = DialogProperties(usePlatformDefaultWidth = false)) {
        var scale by remember { mutableFloatStateOf(1f) }
        var offset by remember { mutableStateOf(androidx.compose.ui.geometry.Offset.Zero) }
        val transform = rememberTransformableState { factor,pan,_ ->
            scale = (scale*factor).coerceIn(1f,6f)
            offset = if (scale == 1f) androidx.compose.ui.geometry.Offset.Zero else offset + pan
        }
        Box(Modifier.fillMaxSize().background(Navy).safeDrawingPadding()) {
            Image(picture,"Pinch to zoom",Modifier.fillMaxSize().graphicsLayer {
                scaleX = scale; scaleY = scale; translationX = offset.x; translationY = offset.y
            }.transformable(transform))
            TextButton({ zoom = false }, Modifier.align(Alignment.TopEnd).background(Navy,rounded)) { Copy("Done",White,17,true) }
        }
    }
}
