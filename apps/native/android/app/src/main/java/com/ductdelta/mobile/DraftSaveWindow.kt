package com.ductdelta.mobile

// A null result keeps the current timer. Replacing it at the deadline
// could postpone the write indefinitely on a busy main thread.
internal class DraftSaveWindow {
    private var deadline: Long? = null
    private var scheduled: Long? = null

    fun edit(now: Long): Long? {
        if (scheduled?.let { it <= now } == true) return null
        val limit = deadline ?: (now + 2_000)
        val due = minOf(limit, now + 250)
        if (due == scheduled) return null
        deadline = limit
        scheduled = due
        return due
    }

    fun reset() {
        deadline = null
        scheduled = null
    }
}
