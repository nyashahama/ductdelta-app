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
fun FieldModel.VisitProgress(id: String, job: String, order:Record? = null) {
    val day = order != null
    val owner = LocalLifecycleOwner.current
    val fresh = refreshNumber
    val cursor = if (day) 0 else record.rows("events").lastOrNull()?.int("seq")
    var snapshot by remember(id) { mutableStateOf(obj()) }
    var stage by remember(id,fresh,cursor) { mutableStateOf("") }
    var paused by remember(id,fresh,cursor) { mutableStateOf(false) }
    var longWait by remember(id,fresh,cursor) { mutableStateOf(false) }
    var failed by remember(id,fresh,cursor) { mutableStateOf(false) }
    LaunchedEffect(owner,id,fresh,cursor,paused) {
        if (paused || id.isEmpty()) return@LaunchedEffect
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            try {
                failed = false
                workspace.observeVisit(id,job,if (day) null else record, { stage = it }) { data ->
                    if (day) snapshot = data
                    else if (route.page == Page.VISIT && route.id == id && !busy && data !== record) record = data
                }
            } catch (e:CancellationException) {
                throw e
            } catch (e:Exception) {
                snapshot = obj()
                failed = true
                streamFailed(e)
            }
        }
    }
    if (day) {
        val visit = workspace.displayVisit(snapshot)
        val status = visitPreview(visit,stage)
        if (status.isNotBlank()) Copy(status,Mint,16,true)
        val next = order?.let { dayShortcut(it,visit,user.id,workspace.drafts,workspace.queue) }
        if (next != null) {
            Copy(dayDetails(next,visit),White,16,true)
            Action(next.title) { perform { open(next.route) } }
        } else if (failed) {
            Copy("Visit details unavailable.",White,15)
            Action("Retry visit",false) { resume() }
        }
        return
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
