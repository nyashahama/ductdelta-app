package com.ductdelta.mobile

// Subtract complete elapsed seconds, including time the phone spent asleep.
internal class ActionDelay(private val seconds: Int, private val startedAtMs: Long) {
    fun remaining(nowMs: Long): Int {
        val elapsed = (nowMs - startedAtMs).coerceAtLeast(0L) / 1_000
        return (seconds - elapsed).coerceAtLeast(0L).toInt()
    }
}

// Keep the action name visible when several controls share a countdown.
class RetryAction(title: String, wait: Int, enabled: Boolean = true) {
    val label = if (wait > 0) CommonStrings.wait(title, wait) else title
    val enabled = enabled && wait == 0
}
