package com.ductdelta.mobile

fun loginCode(input: String) = input.filter { it in '0'..'9' }.take(6)

// A resend can fail while the previous code is still usable. Only a failed
// verification can reject those digits. The buttons show the live deadlines.
class LoginFailure(issue: ServiceError, verifying: Boolean) {
    val rejected = verifying && issue.status == 401
    val seconds =
        when {
            issue.status != 429 -> 0
            issue.retryAfter > 0 -> issue.retryAfter
            verifying -> 1
            else -> 30
        }
    val message =
        when {
            rejected -> "Enter the newest code sent to the address above."
            issue.status == 429 -> if (verifying) attemptLimit else requestLimit
            else -> issue.message.orEmpty()
        }

    companion object {
        private const val requestLimit = "Too many code requests."
        private const val attemptLimit = "Too many attempts."

        fun expired(message: String, resend: Int, verify: Int) =
            (message == requestLimit && resend == 0) || (message == attemptLimit && verify == 0)
    }
}

// Distinct server deadlines survive switching to mail, but never go to disk.
class LoginLimits {
    private val until = mutableMapOf<Pair<String, Boolean>, Long>()

    fun pause(email: String, verifying: Boolean, seconds: Int, now: Long) {
        until.entries.removeAll { it.value <= now }
        val id = email.trim().lowercase() to verifying
        until[id] = maxOf(until[id] ?: 0, now + seconds)
    }

    fun remaining(email: String, verifying: Boolean, now: Long): Int {
        val id = email.trim().lowercase() to verifying
        return ((until[id] ?: 0) - now).coerceIn(0, Int.MAX_VALUE.toLong()).toInt()
    }
}

// Automatic submission still leaves an explicit retry after a lost reply.
class CodeLayout(typing: Boolean, private val compact: Boolean, digits: Int, wait: Int) {
    val brief = typing && compact
    val showWelcome = !brief

    fun welcomeForEmail(problem: Boolean) = showWelcome && !(compact && problem)

    val showVerify = !typing || digits == 6 || wait > 0
    val expiry = if (brief) "Use within 10 min" else "Enter the six digits within 10 minutes."

    fun feedback(message: String) =
        if (!brief) message
        else
            when (message) {
                "Enter the newest code sent to the address above." -> "Try the latest code."
                "Enter a valid work email." -> "Invalid email."
                "No connection. Check your network and try again." -> "No connection."
                else -> message
            }
}

// Leave room for about 9 em of text and the cursor before allowing the
// native single-line editor to scroll. Keep the user's actual type size.
class SignInInsets(width: Float, em: Float, compact: Boolean) {
    private val budget = ((width - 8.75f * em - 4f) / 2).coerceAtLeast(9f)
    val page = (budget - 16f).coerceIn(4f, if (compact) 10f else 20f)
    val email = (budget - page).coerceIn(5f, 16f)
}
