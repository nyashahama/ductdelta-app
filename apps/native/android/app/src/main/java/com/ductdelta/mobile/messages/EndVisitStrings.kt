package com.ductdelta.mobile

object EndVisitStrings {
    const val safety = "safety concern"
    const val feedback = "check feedback"
    const val unsentSafety = "Your safety concern won’t be sent."
    const val observation = "observation"
    const val reading = "reading"
    const val checkJob = "Check the work order before ending this visit."
    const val fixed = "Fixed without guidance"
    const val wrongUnit = "Wrong unit"
    const val escalated = "Contacted a lead"
    const val other = "Other"
    const val chooseReason = "Choose a reason."
    const val repairReport = "repair report"
    const val discard = "End and discard drafts"
    const val changed = "The visit or draft changed. Review it before ending the diagnosis."
    const val escalationHint = "This records the contact. It won’t send a lead request."
    const val note = "End note"

    fun detail(reason: String, losses: List<String>, safety: Boolean): String {
        val intro = "$reason. The job stays open."
        if (losses.isEmpty()) return "$intro Guided checks for this visit will end."
        val list =
            if (losses.size > 1) losses.dropLast(1).joinToString(", ") + " and " + losses.last()
            else losses.last()
        val warning = if (safety) "$unsentSafety " else ""
        val drafts = if (losses.size == 1) "$list draft" else "$list drafts"
        return "$warning$intro Once the server confirms, this phone will delete the unsent $drafts for this visit."
    }
}
