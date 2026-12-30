package com.ductdelta.mobile

data class MeterStatus(val full: String, val compact: String)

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

    // One short line per count fits beside the linear scale. The toolbar
    // and assistive technology keep the same wording as the full banner.
    fun meterStatus(offline: Boolean): MeterStatus {
        val full = status(offline)
        val lines = buildList {
            if (offline) add(CommonStrings.offline)
            if (attention > 0) add(SyncStrings.toReview(attention))
            if (waiting > 0) add(SyncStrings.waitingCount(waiting))
            if (offline && attention == 0 && waiting == 0) add(SyncStrings.viewing)
        }
        return MeterStatus(full, lines.joinToString("\n").ifEmpty { full })
    }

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
