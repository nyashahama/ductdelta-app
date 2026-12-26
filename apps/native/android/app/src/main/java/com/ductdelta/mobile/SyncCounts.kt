package com.ductdelta.mobile

class SyncCounts(queue: List<Record>, val drafts: Int) {
    val attention = queue.count { it.has("error") }
    val waiting = queue.size - attention
    val signOutWarning: String?
        get() =
            when {
                waiting + attention == 0 && drafts == 0 -> null
                waiting + attention == 0 ->
                    "Signing out removes your drafts from this phone. Finish them first. Drafts don’t sync automatically."
                drafts == 0 ->
                    "Signing out removes unsent changes from this phone. Check sync first."
                else ->
                    "Signing out removes unsent changes and drafts from this phone. Sync changes and finish your drafts first."
            }

    val summary
        get() = joined("Waiting, $waiting", "Needs attention, $attention", "Drafts, $drafts")

    fun status(offline: Boolean): String {
        val issue =
            when (attention) {
                0 -> ""
                1 -> "1 needs attention"
                else -> "$attention need attention"
            }
        val details = joined(issue, if (waiting > 0) "$waiting waiting" else "")
        return if (offline) "Offline · " + details.ifEmpty { "Viewing saved work" }
        else details.ifEmpty { "All changes sent" }
    }
}

val Workspace.counts
    get() = SyncCounts(queue, drafts.length())
