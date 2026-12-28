package com.ductdelta.mobile

object DayStrings {
    const val reviewSync = "Review sync"
    const val reviewStop = "Review safety stop"
    const val continueRepair = "Continue repair"
    const val resumeReading = "Resume reading"
    const val reviewConclusion = "Review conclusion"
    const val continueVisit = "Continue visit"
    const val draft = "Draft"
    const val savedJob = "Saved job"
    const val savedUnit = "Saved unit"
    const val savedVisit = "Saved visit"
    const val savedLog = "Saved log"
    const val assignedToYou = "Assigned to you"
    const val otherTechnician = "Assigned to another technician"
    const val todayReport = "Today’s report"
    const val inProgress = "In progress"
    const val openAssigned = "Open assigned work order"
    const val safetyStop = "Safety stop. Consult your lead."
    const val openDiagnosis = "Open the diagnosis"
    const val visitUnavailable = "Visit details unavailable."
    const val retryVisit = "Retry visit"
    const val reconnect = "Reconnect to load more jobs."
    const val unavailable = "Couldn’t check your workday. Try again."
    const val checkingSaved = "Checking saved jobs"
    const val title = "Your day"
    const val openProfile = "Open profile"
    const val reviewEarlier = "Review earlier work"
    const val earlierVersion = "Earlier version of DuctDelta"
    const val showingSaved = "Showing saved jobs."
    const val noSaved = "No saved jobs here"
    const val empty = "No visits scheduled"
    const val tryAgain = "Refresh to check for assignments or start a new job."
    const val refresh = "Refresh schedule"
    const val openJobs = "Open jobs"
    const val recent = "Recently finished"
    const val chooseJob = "Choose job"

    fun manual(status: String) = "Manual · $status"

    fun jobs(count: Int) = if (count == 1) "1 job" else "$count jobs"

    fun assigned(name: String) = "Assigned to $name"

    fun inactive(name: String) = "Assigned to $name (inactive)"

    fun group(label: String, count: Int) = "$label   /   $count"
}
