package com.ductdelta.mobile

// Keep the action name visible when several controls share a countdown.
class RetryAction(title: String, wait: Int, enabled: Boolean = true) {
    val label = if (wait > 0) CommonStrings.wait(title, wait) else title
    val enabled = enabled && wait == 0
}
