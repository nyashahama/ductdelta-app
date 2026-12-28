enum SignInStrings {
    static let checkEmail = "Check your email"
    static let changeEmail = "Change email"
    static let code = "Email code"
    static let length = "6 digits"
    static let verify = "Verify & sign in"
    static let resend = "Send a new code"
    static let serverChanged = "Server changed"
    static let restoreEarlier =
        "Keep this app installed. Ask your lead to restore the original server connection to finish earlier work."
    static let needsOriginal = "Server changed. Earlier work needs the original server."
    static let welcome = "Welcome back"
    static let instructions = "Enter your work email to receive a sign-in code."
    static let email = "Work email"
    static let compactExample = "me@work.test"
    static let example = "you@company.com"
    static let send = "Send code"
    static let missingCode = "No invite or code?"
    static let checkInvite =
        "Check your work email and spam folder. Ask your company administrator to check your invitation."
    static let emailAdmin = "Email your administrator"
    static let mailUnavailable = "Couldn’t open email. Contact your company administrator directly."
    static let invalidEmail = "Enter a valid work email."
    static let invalidCode = "Enter all six digits."
    static let signedOut = "Signed out on this phone. Review signed-in devices when you reconnect."
    static let requestLimit = "Too many code requests."
    static let verificationLimit = "Too many attempts."
    static let newestCode = "Enter the newest code sent to the address above."
    static let expires = "Use within 10 min"
    static let instructionsLong = "Enter the six digits within 10 minutes."
    static let latestCode = "Try the latest code."
    static let invalid = "Invalid email."
    static let offline = "No connection."

    static func resendIn(_ seconds: Int) -> String {
        "Resend in \(seconds) s"
    }
}
