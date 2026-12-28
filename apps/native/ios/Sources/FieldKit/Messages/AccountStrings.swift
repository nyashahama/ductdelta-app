enum AccountStrings {
    static let hideFontLicense = "Hide font license"
    static let fontLicense = "Geist font license"
    static let licenseSummary = "Geist uses the SIL Open Font License, Version 1.1."
    static let history = "Job history"
    static let manuals = "Saved manuals"
    static let appName = "DuctDelta"
    static let signOutQuestion = "Sign out of DuctDelta?"
    static let checkSync = "Check sync"
    static let signOutWarning = "Remove this account’s saved data and unsent changes from this phone?"
    static let privacy = "Data & privacy"
    static let contactAdmin = "Contact your company administrator about your work data."
    static let setupIncomplete = "Setup incomplete"
    static let missingServer = "This build needs a valid DuctDelta server address. Contact your administrator."
    static let checking = "Checking access and saved work…"
    static let update = "Update DuctDelta to continue."
    static let linkSignIn = "Sign in, then open the link again."
    static let finishReview = "Finish reviewing your changes, then open the link again."
    static let linkUnavailable = "This link is unavailable for this account."
    static let admin = "Administrator"
    static let lead = "Lead"
    static let verifyInstallation = "Could not verify this installation."
    static let unlock = "Unlock your phone to access DuctDelta."
    static let secureInstallation = "Could not secure this installation."
    static let loginFailed = "Couldn't update your secure login."
    static let draftsWarning =
        "Signing out removes your drafts from this phone. Finish them first. Drafts don’t sync automatically."
    static let unsentWarning = "Signing out removes unsent changes from this phone. Check sync first."
    static let bothWarning =
        "Signing out removes unsent changes and drafts from this phone. Sync changes and finish your drafts first."
    static let invalid = "Invalid account."
    static let previous = "Finish removing the previous account first."
    static let unconfirmed = "Couldn't confirm this account."
    static let signInAgain = "Sign in again."

    static func iOS(_ version: String) -> String {
        "iOS · \(version)"
    }

    static func buildNumber(_ build: String) -> String {
        "Build \(build)"
    }
}
