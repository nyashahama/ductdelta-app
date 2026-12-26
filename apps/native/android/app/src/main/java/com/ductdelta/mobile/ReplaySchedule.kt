package com.ductdelta.mobile

/** One queue per sign-in. Only a server deadline survives a restart. */
internal class ReplaySchedule(serverUntilMs: Long = 0, legacyUntilSeconds: Long = 0) {
    var serverUntilMs =
        if (serverUntilMs > 0) serverUntilMs
        else legacyUntilSeconds.coerceIn(0L, Long.MAX_VALUE / 1_000) * 1_000
        private set

    private var localUntilMs = 0L
    private var backoffSeconds = 1

    /** The server wait controls the countdown and disables manual retry. */
    fun retryIn(nowMs: Long): Int {
        if (serverUntilMs <= nowMs) return 0
        return ((serverUntilMs - nowMs - 1) / 1_000 + 1)
            .coerceAtMost(Int.MAX_VALUE.toLong())
            .toInt()
    }

    fun mayStart(nowMs: Long, interrupt: Boolean = false) =
        nowMs >= serverUntilMs && (interrupt || nowMs >= localUntilMs)

    fun isDue(nowMs: Long) = (serverUntilMs > 0 || localUntilMs > 0) && mayStart(nowMs)

    /** Jitter is milliseconds per second, applied after capping the base delay. */
    fun recordFailure(nowMs: Long, retryAfter: Int = 0, jitter: Int = (-200..200).random()) {
        localUntilMs = nowMs + backoffSeconds * (1_000 + jitter)
        backoffSeconds = minOf(60, backoffSeconds * 2)
        if (retryAfter > 0) serverUntilMs = maxOf(serverUntilMs, nowMs + retryAfter * 1_000L)
    }

    fun reset() {
        serverUntilMs = 0
        localUntilMs = 0
        backoffSeconds = 1
    }
}
