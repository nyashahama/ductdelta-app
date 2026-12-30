package com.ductdelta.mobile

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.*
import androidx.lifecycle.compose.LocalLifecycleOwner
import java.util.UUID
import kotlinx.coroutines.delay

// Android 10+ can keep writing a valid audio file while another app takes the mic.
private fun MediaRecorder.hasInput(): Boolean =
    Build.VERSION.SDK_INT < 29 ||
        runCatching { activeRecordingConfiguration?.isClientSilenced == false }.getOrDefault(false)

@Composable
fun FieldModel.Voice(purpose: VoicePurpose, onRecord: (ByteArray, Int) -> Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val send by rememberUpdatedState(onRecord)
    val file = remember { VoiceScratch.current.next(context.cacheDir) }
    val gate = remember { VoiceGate() }
    var take by remember { mutableStateOf<UUID?>(null) }
    var waiting by remember { mutableStateOf<UUID?>(null) }
    var granted by remember { mutableStateOf<UUID?>(null) }
    var audio by remember { mutableStateOf<MediaRecorder?>(null) }
    var monitor by remember { mutableStateOf<AudioManager.AudioRecordingCallback?>(null) }
    var started by remember { mutableLongStateOf(0L) }
    var elapsed by remember { mutableIntStateOf(0) }
    var pending by remember { mutableStateOf<Pair<ByteArray, Int>?>(null) }
    var denied by remember { mutableStateOf(false) }
    var interrupted by remember { mutableStateOf(false) }
    fun active() = owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)

    fun release(device: MediaRecorder) {
        if (Build.VERSION.SDK_INT >= 29) {
            monitor?.let { runCatching { device.unregisterAudioRecordingCallback(it) } }
            monitor = null
        }
        device.release()
    }

    fun end(reason: TakeEnd) {
        val id = take ?: return
        take = null
        granted = null
        val device = audio
        audio = null
        val recording =
            reason != TakeEnd.CANCEL &&
                reason != TakeEnd.INTERRUPT &&
                active() &&
                device?.hasInput() == true
        val result = gate.finish(id, reason, recording)
        if (device == null) return
        val duration = (SystemClock.elapsedRealtime() - started).toInt()
        val ok = runCatching { device.stop() }.isSuccess
        release(device)
        try {
            when (result) {
                TakeResult.DISCARD -> return
                TakeResult.INTERRUPTED -> {
                    interrupted = true
                    return
                }
                TakeResult.REVIEW, TakeResult.SUBMIT -> Unit
            }
            if (!ok || duration !in 500..60000 || !file.isFile || file.length() == 0L) {
                error = VoiceStrings.tooShort
                return
            }
            val bytes = file.readBytes()
            if (result == TakeResult.REVIEW || busy) pending = bytes to duration
            else send(bytes, duration)
        } catch (_: Exception) {
            error = VoiceStrings.notAvailable
        } finally {
            file.delete()
        }
    }

    fun interrupt(id: UUID) {
        if (take != id) return
        end(TakeEnd.INTERRUPT)
    }

    fun start(id: UUID) {
        if (!gate.canStart(id, active()) || audio != null) return
        granted = null
        var device: MediaRecorder? = null
        try {
            @Suppress("DEPRECATION")
            val recorder =
                if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else MediaRecorder()
            device = recorder
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            recorder.setAudioSamplingRate(44100)
            recorder.setAudioEncodingBitRate(64000)
            recorder.setMaxDuration(61000)
            recorder.setOutputFile(file.absolutePath)
            recorder.setOnErrorListener { _, _, _ -> interrupt(id) }
            recorder.setOnInfoListener { _, what, _ ->
                if (
                    what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED ||
                        what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_FILESIZE_REACHED
                )
                    interrupt(id)
            }
            recorder.prepare()
            if (Build.VERSION.SDK_INT >= 29) {
                val callback =
                    object : AudioManager.AudioRecordingCallback() {
                        override fun onRecordingConfigChanged(
                            configs: List<AudioRecordingConfiguration>
                        ) {
                            if (configs.any { it.isClientSilenced }) interrupt(id)
                        }
                    }
                recorder.registerAudioRecordingCallback(context.mainExecutor, callback)
                monitor = callback
            }
            recorder.start()
            audio = recorder
            elapsed = 0
            started = SystemClock.elapsedRealtime()
        } catch (_: Exception) {
            device?.let { release(it) }
            file.delete()
            end(TakeEnd.CANCEL)
            error = VoiceStrings.noMicrophone
        }
    }

    fun allowed() =
        context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
    val permission =
        rememberLauncherForActivityResult(RequestPermission()) { ok ->
            val id = waiting
            waiting = null
            if (id != null && id == take) {
                if (!ok) {
                    end(TakeEnd.CANCEL)
                    denied = true
                } else if (active()) start(id) else granted = id
            }
        }

    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    fun begin(held: Boolean) {
        if (!active() || take != null || waiting != null || busy) return
        // Make room for both actions without shifting a pressed target.
        if (!held) {
            keyboard?.hide()
            focus.clearFocus()
        }
        interrupted = false
        val id = gate.begin(held)
        take = id
        if (allowed()) start(id)
        else {
            waiting = id
            permission.launch(Manifest.permission.RECORD_AUDIO)
        }
    }

    DisposableEffect(owner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> {
                    if (allowed()) denied = false
                    granted?.let { start(it) }
                }
                Lifecycle.Event.ON_PAUSE -> {
                    if (audio != null) end(TakeEnd.INTERRUPT)
                    else if (gate.held) end(TakeEnd.CANCEL)
                }
                Lifecycle.Event.ON_STOP -> end(TakeEnd.CANCEL)
                else -> Unit
            }
        }
        owner.lifecycle.addObserver(observer)
        onDispose {
            owner.lifecycle.removeObserver(observer)
            end(TakeEnd.CANCEL)
            file.delete()
        }
    }
    LaunchedEffect(audio) {
        val recording = audio
        if (recording != null) {
            while (elapsed < 59 && recording === audio) {
                delay(250)
                elapsed = ((SystemClock.elapsedRealtime() - started) / 1000).toInt()
            }
            if (recording === audio) end(TakeEnd.LIMIT)
        }
    }

    val first = remember { BringIntoViewRequester() }
    val ready = pending
    if (ready != null) {
        Box(Modifier.bringIntoViewRequester(first)) {
            Copy(VoiceStrings.choose(purpose.subject), Ink)
        }
        Action(purpose.commit, enabled = !busy) {
            if (active()) {
                send(ready.first, ready.second)
                pending = null
            }
        }
        VoiceFooter(first) { Action(VoiceStrings.discard, false) { pending = null } }
        return
    }
    if (denied) {
        Box(Modifier.bringIntoViewRequester(first)) { Alert(VoiceStrings.denied) }
        Action(VoiceStrings.settings, false) {
            context.startActivity(
                Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    ("package:" + context.packageName).toUri(),
                )
            )
        }
        VoiceFooter(first) { Action(VoiceStrings.continueWithout, false) { denied = false } }
        return
    }
    val label =
        when {
            audio != null -> purpose.recording(gate.held)
            take != null -> VoiceStrings.preparing
            else -> VoiceStrings.record(purpose.subject)
        }
    fun tap() {
        if (audio != null && !busy) end(TakeEnd.SEND) else if (take == null) begin(false)
    }
    Box(
        Modifier.fillMaxWidth()
            .bringIntoViewRequester(first)
            .clip(rounded)
            .background(if (audio == null) Sky else Blue)
            .semantics(mergeDescendants = true) {
                role = Role.Button
                onClick(label) {
                    tap()
                    true
                }
                if (take == null)
                    onLongClick(VoiceStrings.handsFree) {
                        begin(false)
                        true
                    }
            }
            .focusable()
            .pointerInput(Unit) {
                awaitEachGesture {
                    val down = awaitFirstDown()
                    // A drag consumed by the surrounding scroll gets no microphone access.
                    val short =
                        withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                            waitForUpOrCancellation() != null
                        }
                    if (short == true) tap()
                    else if (short == null && take == null) {
                        begin(true)
                        while (true) {
                            val pointer =
                                awaitPointerEvent().changes.firstOrNull { it.id == down.id }
                            val x = pointer?.position?.x ?: -1f
                            val y = pointer?.position?.y ?: -1f
                            if (
                                pointer == null ||
                                    pointer.isConsumed ||
                                    x < 0 ||
                                    y < 0 ||
                                    x > size.width ||
                                    y > size.height
                            ) {
                                if (gate.held) end(TakeEnd.CANCEL)
                                break
                            }
                            pointer.consume()
                            if (!pointer.pressed) {
                                if (gate.held) end(TakeEnd.RELEASE)
                                break
                            }
                        }
                    }
                }
            }
            .heightIn(min = 54.dp)
            .padding(14.dp),
        contentAlignment = Alignment.Center,
    ) {
        Copy(label, if (audio == null) OnSecondary else White, 17, true)
    }
    if (audio != null) Copy(VoiceStrings.recording(purpose.subject, elapsed, label), Ink, 16, true)
    else if (interrupted) {
        VoiceFooter(first) { Alert(VoiceStrings.interrupted) }
    } else if (take == null) Copy(purpose.hint, size = 15)
    if (take != null) {
        VoiceFooter(first, reveal = audio != null && !gate.held) {
            Action(VoiceStrings.cancel, false) { end(TakeEnd.CANCEL) }
        }
    }
}

// Reveal both ends once per change of controls. Never chase the timer or
// move Record out from under a finger that's still holding it.
@Composable
private fun VoiceFooter(
    first: BringIntoViewRequester,
    reveal: Boolean = true,
    content: @Composable () -> Unit,
) {
    val last = remember { BringIntoViewRequester() }
    Box(Modifier.bringIntoViewRequester(last).padding(bottom = 4.dp)) { content() }
    if (reveal) {
        val owner = LocalLifecycleOwner.current
        // A turn or split-screen resize can move a running recorder offscreen.
        LaunchedEffect(owner, LocalWindowInfo.current.containerSize) {
            owner.lifecycle.withResumed {}
            withFrameNanos {}
            first.bringIntoView()
            last.bringIntoView()
        }
    }
}
