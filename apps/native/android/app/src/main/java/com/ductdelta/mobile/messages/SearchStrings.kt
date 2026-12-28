package com.ductdelta.mobile

object SearchStrings {
    const val mine = "My work"
    const val allJobs = "All jobs"
    const val hint = "Search by site, address, work order, issue, make, model or serial."
    const val limit = "Use 201 characters or fewer."
    const val savedVisits = "Saved visits only"
    const val savedJobs = "Saved jobs"
    const val checkingVisits = "Checking visits…"
    const val checkingJobs = "Checking jobs…"
    const val noSavedVisits = "No saved visits. Reconnect to check History."
    const val noHistory = "No completed or cancelled jobs."
    const val offlineEmpty = "No saved matches. Reconnect to search all jobs."
    const val noResults = "No matching jobs. Try a shorter search."
    const val checkUpdates = "Check for updates"

    fun checking(title: String) = "$title · Checking…"

    fun matches(count: Int, more: Boolean): String {
        if (more) return "$count+ matches"
        return if (count == 1) "1 match" else "$count matches"
    }

    fun visits(count: Int, more: Boolean): String {
        if (more) return "$count+ visits"
        return if (count == 1) "1 visit" else "$count visits"
    }
}
