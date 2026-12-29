package com.ductdelta.mobile

object AccountStrings {
    const val hideFontLicense = "Hide font license"
    const val fontLicense = "Geist font license"
    const val history = "Job history"
    const val manuals = "Saved manuals"
    const val appName = "DuctDelta"
    const val signOutQuestion = "Sign out of DuctDelta?"
    const val checkSync = "Check sync"
    const val signOutWarning =
        "Remove this account’s saved data and unsent changes from this phone?"
    const val privacy = "Data & privacy"
    const val contactAdmin = "Contact your company administrator about your work data."
    const val setupIncomplete = "Setup incomplete"
    const val missingServer =
        "This build needs a valid DuctDelta server address. Contact your administrator."
    const val checking = "Checking access and saved work…"
    const val update = "Update DuctDelta to continue."
    const val linkSignIn = "Sign in, then open the link again."
    const val finishReview = "Finish reviewing your changes, then open the link again."
    const val linkUnavailable = "This link is unavailable for this account."
    const val admin = "Administrator"
    const val lead = "Lead"
    const val draftsWarning =
        "Signing out removes your drafts from this phone. Finish them first. Drafts don’t sync automatically."
    const val unsentWarning =
        "Signing out removes unsent changes from this phone. Check sync first."
    const val bothWarning =
        "Signing out removes unsent changes and drafts from this phone. Sync changes and finish your drafts first."
    const val previous = "Finish removing the previous account first."
    const val unconfirmed = "Couldn't confirm this account."

    fun buildNumber(build: String) = "Build $build"

    fun android(version: String) = "Android · $version"
}
