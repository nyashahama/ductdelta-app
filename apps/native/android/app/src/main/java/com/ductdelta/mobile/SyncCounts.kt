package com.ductdelta.mobile

data class MeterStatus(val full: String, val compact: String)

class SyncCounts(
    queue: List<Record>,
    val drafts: Int,
    hasSent: Boolean = false,
    private val earlierClear: Boolean = true,
) {
    val attention = queue.count { it.has("error") }
    val waiting = queue.size - attention
    val allSent = hasSent && earlierClear && queue.isEmpty() && drafts == 0
    val draftDetail
        get() = joined(SyncStrings.draftsCount(drafts), SyncStrings.onlyHere)

    fun heading(offline: Boolean, waitingOnSpeech: Boolean): String? =
        when {
            attention > 0 -> SyncStrings.issues(attention)
            waiting > 0 -> if (waitingOnSpeech) SyncStrings.recordings else SyncStrings.waitingCount(waiting)
            !earlierClear -> null
            offline -> SyncStrings.noneWaiting
            else -> status(false)
        }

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
        if (offline) return SyncStrings.offlineSummary(details.ifEmpty { SyncStrings.viewing })
        if (details.isNotEmpty()) return details
        if (!earlierClear) return UpgradeStrings.check
        return if (allSent) SyncStrings.sent else SyncStrings.noneWaiting
    }
}

val Workspace.counts
    get() = SyncCounts(queue, drafts.length(), hasSent = lastSync.isNotEmpty(), earlierClear = earlierClear)
