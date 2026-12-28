package com.ductdelta.mobile

object SignInStrings {
    const val checkEmail = "Check your email"
    const val changeEmail = "Change email"
    const val code = "Email code"
    const val length = "6 digits"
    const val verify = "Verify & sign in"
    const val resend = "Send a new code"
    const val serverChanged = "Server changed"
    const val restoreEarlier =
        "Keep this app installed. Ask your lead to restore the original server connection to finish earlier work."
    const val needsOriginal = "Server changed. Earlier work needs the original server."
    const val welcome = "Welcome back"
    const val instructions = "Enter your work email to receive a sign-in code."
    const val email = "Work email"
    const val compactExample = "me@work.test"
    const val example = "you@company.com"
    const val send = "Send code"
    const val missingCode = "No invite or code?"
    const val checkInvite =
        "Check your work email and spam folder. Ask your company administrator to check your invitation."
    const val emailAdmin = "Email your administrator"
    const val invalidEmail = "Enter a valid work email."
    const val invalidCode = "Enter all six digits."
    const val signedOut = "Signed out on this phone. Review signed-in devices when you reconnect."
    const val requestLimit = "Too many code requests."
    const val verificationLimit = "Too many attempts."
    const val newestCode = "Enter the newest code sent to the address above."
    const val expires = "Use within 10 min"
    const val instructionsLong = "Enter the six digits within 10 minutes."
    const val latestCode = "Try the latest code."
    const val invalid = "Invalid email."
    const val offline = "No connection."
    const val contactDirectly = "Contact your company administrator directly."

    fun resendIn(seconds: Int) = "Resend in $seconds s"
}
