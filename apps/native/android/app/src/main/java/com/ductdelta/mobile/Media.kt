package com.ductdelta.mobile

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import android.os.Build
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import androidx.exifinterface.media.ExifInterface
import androidx.lifecycle.viewModelScope
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import kotlinx.coroutines.*

// Only touch the native app's throwaway captures. Persistent evidence and
// files awaiting an earlier-version import are in separate directories.
fun cleanCaptureCache(context: Context) {
    val cache = context.cacheDir
    VoiceScratch.current.clean(cache)
    val stale = System.currentTimeMillis() - 86_400_000L
    File(cache, "capture").listFiles()?.forEach { file ->
        if (
            file.isFile &&
                file.extension == "jpg" &&
                file.lastModified() < stale &&
                runCatching { UUID.fromString(file.nameWithoutExtension) }.isSuccess
        )
            file.delete()
    }
}

private fun decoded(read: (BitmapFactory.Options) -> Bitmap?): Bitmap {
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    read(options)
    require(options.outWidth > 0 && options.outHeight > 0)
    options.inSampleSize = imageSample(options.outWidth, options.outHeight)
    options.inJustDecodeBounds = false
    return checkNotNull(read(options))
}

private fun encode(context: Context, uri: Uri): ByteArray {
    val resolver = context.contentResolver
    val source = decoded { options ->
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
    }
    val (flipped, degrees) =
        runCatching {
                resolver.openInputStream(uri)?.use { stream ->
                    val exif = ExifInterface(stream)
                    exif.isFlipped to exif.rotationDegrees
                }
            }
            .getOrNull() ?: (false to 0)
    val scale = photoScale(source.width, source.height)
    val matrix =
        Matrix().apply {
            setScale(if (flipped) -scale else scale, scale)
            postRotate(degrees.toFloat())
        }
    val result = Bitmap.createBitmap(source, 0, 0, source.width, source.height, matrix, true)
    if (result !== source) source.recycle()
    return try {
        ByteArrayOutputStream().use {
            check(result.compress(Bitmap.CompressFormat.JPEG, 85, it))
            it.toByteArray()
        }
    } finally {
        result.recycle()
    }
}

private fun FieldModel.currentPhotoScope(scope: PhotoScope) =
    signedIn &&
        workspace.signedIn &&
        !workspace.updateRequired &&
        !locked &&
        scope.epoch == workspace.epoch &&
        scope.route == route

private const val photoError = MediaStrings.chooseAnother
private const val maximumPhotoZoom = 6f

private fun FieldModel.readPhoto(
    context: Context,
    token: UUID,
    scope: PhotoScope,
    uri: Uri?,
    file: File? = null,
) {
    fun waiting() = currentPhotoScope(scope) && photo.matches(token, scope) && !photo.hasPreview
    if (uri == null || !waiting()) {
        file?.delete()
        photo = photo.complete(token, scope, null)
        return
    }
    viewModelScope.launch {
        try {
            val bytes = withContext(Dispatchers.IO) { encode(context, uri) }
            if (waiting()) photo = photo.complete(token, scope, bytes)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            if (waiting()) {
                photo = photo.complete(token, scope, null)
                error = photoError
            }
        } finally {
            file?.delete()
        }
    }
}

// Bind each callback to its original request, even if a different check is
// visible when Android returns. Re-register after rotation without relaunching.
private class PhotoLaunchers(
    private val model: FieldModel,
    private val context: Context,
    private val registry: ActivityResultRegistry,
) {
    private var active: UUID? = null
    private var camera: ActivityResultLauncher<Uri>? = null
    private var picker: ActivityResultLauncher<PickVisualMediaRequest>? = null

    private fun file(token: UUID) = File(context.cacheDir, "capture/$token.jpg")

    fun close() {
        camera?.unregister()
        picker?.unregister()
        camera = null
        picker = null
        active?.let { if (it != model.photo.token) file(it).delete() }
        active = null
    }

    fun bind() {
        val review = model.photo
        val token = if (review.hasPreview) null else review.token
        if (active == token) return
        close()
        val scope = review.scope ?: return
        if (token == null) return
        active = token
        val capture = file(token)
        camera =
            registry.register("camera-$token", TakePicture()) { ok ->
                model.readPhoto(
                    context,
                    token,
                    scope,
                    if (ok) Uri.fromFile(capture) else null,
                    capture,
                )
            }
        picker =
            registry.register("picker-$token", PickVisualMedia()) { uri ->
                model.readPhoto(context, token, scope, uri)
            }
    }

    fun open(scope: PhotoScope, take: Boolean) {
        if (model.busy || model.photo.pending || !model.currentPhotoScope(scope)) return
        model.photo = model.photo.begin(scope)
        val token = model.photo.token ?: return
        model.error = ""
        try {
            bind()
            if (take) {
                val capture = file(token)
                capture.parentFile?.mkdirs()
                checkNotNull(camera)
                    .launch(
                        FileProvider.getUriForFile(context, context.packageName + ".files", capture)
                    )
            } else checkNotNull(picker).launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly))
        } catch (_: Exception) {
            model.photo = model.photo.complete(token, scope, null)
            close()
            model.error = if (take) MediaStrings.noCamera else MediaStrings.noPicker
        }
    }
}

private val LocalPhotoLaunchers =
    staticCompositionLocalOf<PhotoLaunchers> { error("Missing photo host") }

@Composable
fun FieldModel.PhotoHost(content: @Composable () -> Unit) {
    val registry = checkNotNull(LocalActivityResultRegistryOwner.current).activityResultRegistry
    val context = LocalContext.current.applicationContext
    val launchers = remember(registry, this) { PhotoLaunchers(this, context, registry) }
    DisposableEffect(launchers) { onDispose { launchers.close() } }
    SideEffect { launchers.bind() }
    CompositionLocalProvider(LocalPhotoLaunchers provides launchers, content = content)
    val review = photo
    val scope = review.scope ?: return
    val token = review.token ?: return
    if (!currentPhotoScope(scope)) {
        LaunchedEffect(review) { photo = photo.discard(token, scope) }
        return
    }
    key(token) { PhotoDialog(review, token, scope) }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FieldModel.Photo(purpose: PhotoPurpose) {
    val launchers = LocalPhotoLaunchers.current
    val scope = PhotoScope(workspace.epoch, route, purpose)
    val ready = !busy && !photo.pending
    FlowRow(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // Reserve the whole label when deciding whether to wrap. Weight
        // then shares the line evenly, or fills it for a single button.
        val button = Modifier.weight(1f).width(IntrinsicSize.Max)
        Box(button) {
            Action(MediaStrings.capture, false, enabled = ready) { launchers.open(scope, true) }
        }
        Box(button) {
            Action(MediaStrings.choose, false, enabled = ready) { launchers.open(scope, false) }
        }
    }
}

@Composable
private fun FieldModel.PhotoDialog(review: PhotoReview, token: UUID, scope: PhotoScope) {
    var image by remember { mutableStateOf<ImageBitmap?>(null) }
    var zoom by remember { mutableStateOf(false) }
    LaunchedEffect(review) {
        if (!review.hasPreview) return@LaunchedEffect
        try {
            image =
                withContext(Dispatchers.Default) {
                    val bytes = checkNotNull(review.preview)
                    decoded { options ->
                            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
                        }
                        .asImageBitmap()
                }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            if (currentPhotoScope(scope) && photo.matches(token, scope)) {
                photo = photo.discard(token, scope)
                error = photoError
            }
        }
    }
    val picture = image
    if (zoom && picture != null) {
        FieldDialog({ zoom = false }, properties = viewerProperties) {
            PhotoViewer(picture) { zoom = false }
        }
        return
    }
    // Dismissing the system picker cancels its request. Once the image
    // arrives, keep it available until the technician explicitly decides.
    FieldDialog(
        onDismissRequest = {},
        properties = DialogProperties(dismissOnClickOutside = false, dismissOnBackPress = false),
    ) {
        Column(
            Modifier.fillMaxWidth()
                .background(White, rounded)
                .verticalScroll(rememberScrollState())
                .padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Heading(
                if (picture == null) MediaStrings.preparingPhoto
                else
                    when (scope.purpose) {
                        PhotoPurpose.Issue -> MediaStrings.reviewIssue
                        PhotoPurpose.Nameplate -> UnitStrings.reviewPhoto
                        is PhotoPurpose.Visit ->
                            if (scope.purpose.isVisitNote) MediaStrings.visitPhoto
                            else MediaStrings.stepPhoto
                    },
                20,
            )
            if (picture == null || busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (picture != null) {
                Image(
                    picture,
                    MediaStrings.review,
                    Modifier.fillMaxWidth().heightIn(max = 320.dp).clip(rounded).clickable(
                        onClickLabel = MediaStrings.enlarge
                    ) {
                        zoom = true
                    },
                )
                if (error.isNotEmpty()) Alert(error, true)
                if (
                    busy && scope.purpose == PhotoPurpose.Nameplate && transferProgress.isNotEmpty()
                ) {
                    Copy(transferProgress, Ink, 16, true)
                    Action(CommonStrings.cancelScan, false) { stopTransfer() }
                }
                val source = (scope.purpose as? PhotoPurpose.Visit)?.source
                val stale =
                    !busy &&
                        source != null &&
                        scope.currentDestination(
                            currentWork,
                            workspace.displayVisit(record),
                            user.id,
                            workspace.queue,
                        ) != source
                if (stale && error.isEmpty()) {
                    Alert(
                        if (scope.purpose.isVisitNote) MediaStrings.checkJob else MediaStrings.stepChanged,
                        true,
                    )
                }
                val note = if (!stale && scope.purpose.isVisitNote) field("note") else ""
                val offer = validVisitCaption(note)
                if (offer) {
                    Panel {
                        Kicker(MediaStrings.note)
                        Copy(note, Ink)
                        Copy(MediaStrings.captionClearsDraft)
                        Action(MediaStrings.useCaption, false, enabled = !busy) {
                            if (!busy && currentPhotoScope(scope) && photo.matches(token, scope))
                                usePhoto(note)
                        }
                    }
                } else if (note.isNotEmpty()) {
                    Copy(MediaStrings.captionLimit)
                }
                Action(
                    if (offer) MediaStrings.photoOnly else MediaStrings.usePhoto,
                    enabled = !busy && !stale,
                ) {
                    if (!busy && currentPhotoScope(scope) && photo.matches(token, scope)) usePhoto()
                }
            }
            if (review.hasPreview)
                Action(MediaStrings.discardPhoto, false, enabled = !busy) {
                    if (!busy && photo.matches(token, scope)) discardPhoto()
                }
            else Action(CommonStrings.cancel, false) { photo = photo.complete(token, scope, null) }
        }
    }
}

@Composable
fun FieldModel.MediaImage(
    id: String,
    address: String,
    manual: Boolean = false,
    local: Boolean = false,
    queued: Record? = null,
    plate: UnitApproval? = null,
    queuedState: ((Boolean) -> Unit)? = null,
    draft: PhotoGallery? = null,
) {
    var bitmap by remember(id, address) { mutableStateOf<ImageBitmap?>(null) }
    var failed by remember(id, address) { mutableStateOf(false) }
    var zoom by remember(id, address) { mutableStateOf(false) }
    var gallery by remember(id, address, workspace.epoch) { mutableStateOf<PhotoGallery?>(null) }
    LaunchedEffect(id, address, workspace.epoch) {
        bitmap = null
        failed = false
        try {
            val bytes =
                when {
                    draft != null -> workspace.draftImage(draft.entries[draft.index])
                    local -> checkNotNull(workspace.stagedMedia(id))
                    plate != null -> checkNotNull(workspace.reviewPlate(plate))
                    queued != null ->
                        workspace.capture(queued)
                            ?: run {
                                queuedState?.invoke(false)
                                failed = true
                                return@LaunchedEffect
                            }
                    manual -> workspace.manuals.image(id, address, workspace)
                    else -> workspace.image(address)
                }
            bitmap =
                withContext(Dispatchers.Default) {
                    decoded { options ->
                            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
                        }
                        .asImageBitmap()
                }
            if (queued != null) queuedState?.invoke(true)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
    }
    val picture = bitmap
    if (picture == null) {
        if (failed)
            Copy(
                if (plate != null) MediaStrings.nameplateUnavailable
                else if (queued != null) MediaStrings.savedUnavailable
                else if (draft == null) MediaStrings.reconnect else MediaStrings.unavailableDraft
            )
        else LinearProgressIndicator()
        return
    }
    val size =
        if (draft == null) Modifier.fillMaxWidth().heightIn(max = 420.dp)
        else Modifier.fillMaxSize()
    Image(
        picture,
        draft?.label?.let { MediaStrings.open(it) } ?: MediaStrings.openFull,
        size.clip(rounded).clickable { if (draft == null) zoom = true else gallery = draft },
    )
    gallery?.let { source -> EvidenceViewer(source) { gallery = null } }
    if (zoom)
        FieldDialog({ zoom = false }, properties = viewerProperties) {
            PhotoViewer(picture) { zoom = false }
        }
}

@Composable
private fun PhotoViewer(picture: ImageBitmap, close: () -> Unit) {
    var viewport by remember { mutableStateOf(IntSize.Zero) }
    var scale by remember(viewport) { mutableFloatStateOf(1f) }
    var offset by remember(viewport) { mutableStateOf(Offset.Zero) }
    fun adjust(next: Float, pan: Offset = Offset.Zero, anchor: Offset = Offset.Zero) {
        val zoom = next.coerceIn(1f, maximumPhotoZoom)
        val x = photoPanLimit(picture.width, picture.height, viewport.width, viewport.height, zoom)
        val y = photoPanLimit(picture.height, picture.width, viewport.height, viewport.width, zoom)
        val shifted = (offset - anchor) * (zoom / scale) + anchor + pan
        offset = Offset(shifted.x.coerceIn(-x, x), shifted.y.coerceIn(-y, y))
        scale = zoom
    }
    Column(Modifier.fillMaxSize().background(Navy).safeDrawingPadding()) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            val zoomed = scale > 1f
            val canEnlarge = scale < maximumPhotoZoom
            val dimmed = White.copy(alpha = 0.5f)
            TextButton({ adjust(1f) }, enabled = zoomed) {
                Copy(MediaStrings.reset, if (zoomed) White else dimmed, 16, true)
            }
            TextButton(
                { adjust(scale / 1.5f) },
                Modifier.semantics { contentDescription = MediaStrings.zoomOut },
                enabled = zoomed,
            ) {
                Copy("−", if (zoomed) White else dimmed, 23, true)
            }
            TextButton(
                { adjust(scale * 1.5f) },
                Modifier.semantics { contentDescription = MediaStrings.zoomIn },
                enabled = canEnlarge,
            ) {
                Copy("+", if (canEnlarge) White else dimmed, 23, true)
            }
            TextButton(close) { Copy(CommonStrings.done, White, 16, true) }
        }
        Box(
            Modifier.fillMaxWidth()
                .weight(1f)
                .clipToBounds()
                .onSizeChanged { viewport = it }
                .pointerInput(viewport) {
                    detectTapGestures(
                        onDoubleTap = { point ->
                            adjust(
                                if (scale > 1f) 1f else 2.5f,
                                anchor = point - Offset(size.width / 2f, size.height / 2f),
                            )
                        }
                    )
                }
                .pointerInput(viewport) {
                    detectTransformGestures { point, pan, zoom, _ ->
                        adjust(scale * zoom, pan, point - Offset(size.width / 2f, size.height / 2f))
                    }
                }
        ) {
            Image(
                picture,
                MediaStrings.zoomHint,
                Modifier.fillMaxSize().graphicsLayer {
                    scaleX = scale
                    scaleY = scale
                    translationX = offset.x
                    translationY = offset.y
                },
            )
        }
    }
}

// On Android 11 and 12 the system window metrics used for wrap-content
// dialogs can still describe the old orientation. Match the window on those
// releases and apply the current system bar insets in the viewer instead.
private val viewerProperties =
    DialogProperties(
        usePlatformDefaultWidth = false,
        decorFitsSystemWindows = Build.VERSION.SDK_INT !in Build.VERSION_CODES.R..Build.VERSION_CODES.S,
    )

@Composable
fun FieldModel.EvidenceViewer(source: PhotoGallery, close: () -> Unit) {
    var current by remember(source) { mutableStateOf(source) }
    val selection = current
    val entry = selection.entries[selection.index]
    // Density changes can replace the dialog window. The selected page
    // owns the in-flight request, private bitmap and retry countdown.
    val page = key(entry.key) { rememberEvidence(entry) }
    FieldDialog(close, properties = viewerProperties) {
        Column(Modifier.fillMaxSize().background(Navy).safeDrawingPadding()) {
            Box(Modifier.weight(1f).fillMaxWidth()) {
                key(entry.key) { EvidencePage(page, close) }
            }
            Row(
                Modifier.fillMaxWidth().padding(8.dp),
                verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                val arrows =
                    IconButtonDefaults.iconButtonColors(
                        contentColor = White,
                        disabledContentColor = White.copy(alpha = 0.5f),
                    )
                if (selection.entries.size > 1)
                    IconButton(
                        { current = current.moveFrom(selection, -1) },
                        Modifier.size(52.dp).semantics { contentDescription = MediaStrings.previous },
                        enabled = selection.index > 0,
                        colors = arrows,
                    ) {
                        Icon(Icons.AutoMirrored.Filled.KeyboardArrowLeft, null, Modifier.size(28.dp))
                    }
                Copy(
                    selection.caption,
                    White,
                    16,
                    true,
                    Modifier.weight(1f).clearAndSetSemantics {
                        text = AnnotatedString(selection.label)
                        liveRegion = LiveRegionMode.Polite
                    },
                    textAlign = TextAlign.Center,
                )
                if (selection.entries.size > 1)
                    IconButton(
                        { current = current.moveFrom(selection, 1) },
                        Modifier.size(52.dp).semantics { contentDescription = MediaStrings.next },
                        enabled = selection.index < selection.entries.lastIndex,
                        colors = arrows,
                    ) {
                        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, Modifier.size(28.dp))
                    }
            }
        }
    }
}

private class EvidencePreview(
    val image: ImageBitmap?,
    val failure: String,
    val wait: Int,
    val retry: () -> Unit,
)

@Composable
private fun FieldModel.rememberEvidence(entry: PhotoEntry): EvidencePreview {
    var image by remember { mutableStateOf<ImageBitmap?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var failure by remember { mutableStateOf("") }
    var wait by remember { mutableIntStateOf(0) }
    LaunchedEffect(attempt) {
        try {
            val row = workspace.queue.firstOrNull { it.id == entry.change }
            val bytes =
                when {
                    entry.draft != null -> workspace.draftImage(entry)
                    row != null ->
                        workspace.capture(row) ?: throw ServiceError(0, MediaStrings.localMissing)
                    else -> workspace.image(entry.address)
                }
            image =
                withContext(Dispatchers.Default) {
                    decoded { options ->
                            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
                        }
                        .asImageBitmap()
                }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            wait = (e as? ServiceError)?.retryAfter ?: 0
            failure =
                when {
                    wait > 0 -> MediaStrings.retryLater
                    e is ServiceError -> e.message.orEmpty()
                    e is java.io.IOException -> MediaStrings.connectToOpen
                    else -> MediaStrings.photoFailed
                }
            val until = java.time.Instant.now().epochSecond + wait
            while (wait > 0) {
                delay(1000)
                wait =
                    (until - java.time.Instant.now().epochSecond)
                        .coerceIn(0L, Int.MAX_VALUE.toLong())
                        .toInt()
            }
        }
    }
    return EvidencePreview(image, failure, wait) {
        if (wait == 0 && failure.isNotEmpty()) {
            failure = ""
            attempt++
        }
    }
}

@Composable
private fun EvidencePage(page: EvidencePreview, close: () -> Unit) {
    val picture = page.image
    if (picture != null) {
        PhotoViewer(picture, close)
        return
    }
    Column(Modifier.fillMaxSize()) {
        TextButton(close, Modifier.align(Alignment.End)) {
            Copy(CommonStrings.done, White, 16, true)
        }
        Box(
            Modifier.fillMaxWidth().weight(1f).padding(horizontal = 16.dp),
            contentAlignment = Alignment.Center,
        ) {
            if (page.failure.isEmpty()) LinearProgressIndicator(Modifier.fillMaxWidth())
            else
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    // Reserve the whole action before measuring the message. On a
                    // short display the explanation can scroll without moving Retry.
                    Copy(
                        page.failure,
                        White,
                        modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                    )
                    Action(
                        if (page.wait > 0) CommonStrings.retryIn(page.wait) else CommonStrings.tryAgain,
                        false,
                        enabled = page.wait == 0,
                        onClick = page.retry,
                    )
                }
        }
    }
}
