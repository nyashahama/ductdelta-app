package com.ductdelta.mobile

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaRecorder
import androidx.core.net.toUri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.*
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.delay
import java.io.File
import java.util.UUID

@Composable fun FieldModel.Voice(purpose:String = "voice note",onRecord:(ByteArray,Int)->Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val send by rememberUpdatedState(onRecord)
    val file = remember { File(context.cacheDir,uuid7() + ".m4a") }
    val gate = remember { VoiceGate() }
    var take by remember { mutableStateOf<UUID?>(null) }
    var waiting by remember { mutableStateOf<UUID?>(null) }
    var granted by remember { mutableStateOf<UUID?>(null) }
    var audio by remember { mutableStateOf<MediaRecorder?>(null) }
    var started by remember { mutableLongStateOf(0L) }
    var elapsed by remember { mutableIntStateOf(0) }
    var pending by remember { mutableStateOf<Pair<ByteArray,Int>?>(null) }
    var denied by remember { mutableStateOf(false) }
    fun active() = owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)

    fun end(reason:TakeEnd) {
        val id = take ?: return
        take = null
        granted = null
        val result = gate.finish(id,if (active()) reason else TakeEnd.CANCEL)
        val device = audio ?: return
        audio = null
        val duration = (SystemClock.elapsedRealtime() - started).toInt()
        val ok = runCatching { device.stop() }.isSuccess
        device.release()
        try {
            if (result == TakeResult.DISCARD) return
            if (!ok || duration !in 500..60000 || !file.isFile) {
                error = "Recording too short or interrupted. Try again or type instead."
                return
            }
            val bytes = file.readBytes()
            if (result == TakeResult.REVIEW || busy) pending = bytes to duration else send(bytes,duration)
        } catch (_:Exception) { error = "Recording unavailable. You can type instead." }
        finally { file.delete() }
    }

    fun start(id:UUID) {
        if (!gate.canStart(id,active()) || audio != null) return
        granted = null
        var device:MediaRecorder? = null
        try {
            @Suppress("DEPRECATION")
            val recorder = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else MediaRecorder()
            device = recorder
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            recorder.setAudioSamplingRate(44100)
            recorder.setAudioEncodingBitRate(64000)
            recorder.setMaxDuration(61000)
            recorder.setOutputFile(file.absolutePath)
            recorder.setOnErrorListener { _,_,_ -> if (take == id) end(TakeEnd.CANCEL) }
            recorder.prepare()
            recorder.start()
            audio = recorder
            elapsed = 0
            started = SystemClock.elapsedRealtime()
        } catch (_:Exception) {
            device?.release()
            file.delete()
            end(TakeEnd.CANCEL)
            error = "Microphone unavailable. You can type instead."
        }
    }

    fun allowed() = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    val permission = rememberLauncherForActivityResult(RequestPermission()) { ok ->
        val id = waiting
        waiting = null
        if (id != null && id == take) {
            if (!ok) { end(TakeEnd.CANCEL); denied = true }
            else if (active()) start(id)
            else granted = id
        }
    }

    fun begin(held:Boolean) {
        if (!active() || take != null || waiting != null || busy) return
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
                Lifecycle.Event.ON_RESUME -> { if (allowed()) denied = false; granted?.let { start(it) } }
                Lifecycle.Event.ON_PAUSE -> if (audio != null || gate.held) end(TakeEnd.CANCEL)
                Lifecycle.Event.ON_STOP -> end(TakeEnd.CANCEL)
                else -> Unit
            }
        }
        owner.lifecycle.addObserver(observer)
        onDispose { owner.lifecycle.removeObserver(observer); end(TakeEnd.CANCEL); file.delete() }
    }
    LaunchedEffect(audio) {
        val recording = audio
        if (recording != null) {
            while (elapsed < 59 && recording === audio) {
                delay(250)
                elapsed = ((SystemClock.elapsedRealtime()-started)/1000).toInt()
            }
            if (recording === audio) end(TakeEnd.LIMIT)
        }
    }

    val ready = pending
    if (ready != null) {
        Copy("Recording saved on this screen. Send or discard the $purpose.",Ink)
        Action("Send $purpose",enabled = !busy) { if (active()) { send(ready.first,ready.second); pending = null } }
        Action("Discard recording",false) { pending = null }
        return
    }
    if (denied) {
        Alert("Microphone access is off. You can type instead.")
        Action("Open Settings",false) {
            context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,("package:" + context.packageName).toUri()))
        }
        Action("Continue without voice",false) { denied = false }
        return
    }
    val label = when {
        audio != null && gate.held -> "Release to send $purpose"
        audio != null -> "Stop and send $purpose"
        take != null -> "Preparing microphone…"
        else -> "Record $purpose"
    }
    fun tap() {
        if (audio != null && !busy) end(TakeEnd.SEND)
        else if (take == null) begin(false)
    }
    Box(Modifier.fillMaxWidth().clip(rounded).background(if (audio == null) Sky else Blue)
        .semantics(mergeDescendants = true) {
            role = Role.Button
            onClick(label) { tap(); true }
            onLongClick("Hold and release to send") { begin(false); true }
        }.focusable().pointerInput(Unit) {
            awaitEachGesture {
                val down = awaitFirstDown()
                // A drag consumed by the surrounding scroll gets no microphone access.
                val short = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                    waitForUpOrCancellation() != null
                }
                if (short == true) tap()
                else if (short == null && take == null) {
                    begin(true)
                    while (true) {
                        val pointer = awaitPointerEvent().changes.firstOrNull { it.id == down.id }
                        val x = pointer?.position?.x ?: -1f
                        val y = pointer?.position?.y ?: -1f
                        if (pointer == null || pointer.isConsumed || x < 0 || y < 0 || x > size.width || y > size.height) {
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
        }.heightIn(min = 54.dp).padding(14.dp),contentAlignment = Alignment.Center) {
        Copy(label,if (audio == null) Blue else White,17,true)
    }
    if (audio != null) Copy("Recording $purpose · $elapsed of 59 seconds. $label.",Ink,16,true)
    else if (take == null) Copy("Tap for hands-free recording or hold and release to send.",size = 15)
    if (take != null) Action("Cancel recording",false) { end(TakeEnd.CANCEL) }
}
