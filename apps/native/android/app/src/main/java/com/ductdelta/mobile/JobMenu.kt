package com.ductdelta.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog

// Keep the confirmed identity independent of later changes to the live record.
@Composable
fun FieldModel.JobMenu() {
    var review by remember(workspace.epoch, record.id) { mutableStateOf<JobActions?>(null) }
    IconButton({ review = workspace.jobActions(record) }, enabled = !busy) {
        Icon(Icons.Default.MoreVert, "Manage job", tint = Ink)
    }
    val item = review ?: return
    Dialog({ review = null }) {
        Column(
            Modifier.fillMaxWidth()
                .background(White, rounded)
                .verticalScroll(rememberScrollState())
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Heading("Manage job", 25)
            Panel {
                Kicker(item.status)
                Copy(item.context, Ink, 17, true)
            }
            Action("Keep working", false) { review = null }
            if (item.canCancel) {
                Confirm(
                    "Cancel job",
                    item.context + "\n\nRemove this job from active work?",
                    true,
                ) {
                    review = null
                    cancelJob(item)
                }
            } else if (item.refusalID.isNotEmpty()) {
                Link(item.reviewLabel, Icons.Default.Warning) {
                    review = null
                    go(Page.SYNC, item.refusalID)
                }
            } else if (record.flag("pending")) {
                Link("Check sync", Icons.Default.Refresh) {
                    review = null
                    go(Page.SYNC)
                }
            }
        }
    }
}
