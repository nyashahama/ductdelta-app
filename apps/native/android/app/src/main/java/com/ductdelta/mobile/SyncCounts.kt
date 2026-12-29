package com.ductdelta.mobile

class SyncCounts(queue: List<Record>, val drafts: Int) {
    val attention = queue.count { it.has("error") }
    val waiting = queue.size - attention
    val signOutWarning: String?
        get() =
            when {
                waiting + attention == 0 && drafts == 0 -> null
                waiting + attention == 0 -> AccountStrings.draftsWarning
                drafts == 0 -> AccountStrings.unsentWarning
                else -> AccountStrings.bothWarning
            }

    val summary
        get() =
            joined(
                SyncStrings.waitingLabel(waiting),
                SyncStrings.attentionLabel(attention),
                SyncStrings.draftsLabel(drafts),
            )

    fun status(offline: Boolean): String {
        val issue =
            when (attention) {
                0 -> ""
                else -> SyncStrings.issues(attention)
            }
        val details = joined(issue, if (waiting > 0) SyncStrings.waitingCount(waiting) else "")
        return if (offline) SyncStrings.offlineSummary(details.ifEmpty { SyncStrings.viewing })
        else details.ifEmpty { SyncStrings.sent }
    }
}

val Workspace.counts
    get() = SyncCounts(queue, drafts.length())
