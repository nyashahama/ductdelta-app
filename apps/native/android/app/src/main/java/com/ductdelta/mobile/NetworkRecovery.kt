package com.ductdelta.mobile

// One foreground observation per sign-in. Startup and resume already refresh.
internal class NetworkRecovery(private val epoch: Long) {
    private enum class State {
        HEALTHY,
        OFFLINE,
        RECOVERED,
    }

    private var state = State.HEALTHY

    fun observe(online: Boolean) {
        if (!online) state = State.OFFLINE else if (state == State.OFFLINE) state = State.RECOVERED
    }

    fun take(epoch: Long?, busy: Boolean, retryIn: Int): Boolean {
        if (state != State.RECOVERED) return false
        // The existing retry countdown owns replay after a server wait.
        if (epoch != this.epoch || retryIn > 0) {
            state = State.HEALTHY
            return false
        }
        if (busy) return false
        state = State.HEALTHY
        return true
    }
}
