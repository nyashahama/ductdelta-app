package com.ductdelta.mobile

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

@Composable
fun FieldModel.VisitProgress(id: String, job: String) {
    val owner = LocalLifecycleOwner.current
    val fresh = refreshNumber
    val cursor = record.rows("events").lastOrNull()?.int("seq")
    var stage by remember(id,fresh,cursor) { mutableStateOf("") }
    var paused by remember(id,fresh,cursor) { mutableStateOf(false) }
    var longWait by remember(id,fresh,cursor) { mutableStateOf(false) }
    var failed by remember(id,fresh,cursor) { mutableStateOf(false) }
    LaunchedEffect(owner,id,fresh,cursor,paused) {
        if (paused || id.isEmpty()) return@LaunchedEffect
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            try {
                failed = false
                workspace.observeVisit(id,job,record, { stage = it }) { data ->
                    if (route == Route(Page.VISIT,id,job) && !busy && data !== record) record = data
                }
            } catch (e:CancellationException) {
                throw e
            } catch (e:Exception) {
                failed = true
                streamFailed(e)
            }
        }
    }
    LaunchedEffect(id,fresh,cursor) {
        delay(10000)
        longWait = true
    }
    when {
        failed || workspace.offline -> {
            Copy("Waiting for a connection to check the latest evidence.")
            Action("Check connection",false) { perform { refresh() } }
        }
        paused -> {
            Copy("Still working in the background. Refresh to check again, or add a note or photo below.")
            Action("Refresh visit",false) { perform { refresh() } }
        }
        else -> {
            LinearProgressIndicator(Modifier.fillMaxWidth())
            Copy(progressLabel(stage))
            if (longWait) Action("Stop waiting",false) { paused = true }
        }
    }
}
