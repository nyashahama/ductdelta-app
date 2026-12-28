package com.ductdelta.mobile

object DevicesStrings {
    const val confirm = "Sign it out"
    const val signOutQuestion = "Sign this device out?"
    const val signOutInfo = "They’ll need a new code to sign in. You’ll stay signed in here."
    const val reconnect = "Reconnect to sign this device out."
    const val keepSignedIn = "Keep signed in"
    const val thisDevice = "This device"
    const val others = "Other devices"
    const val select = "Select a device to review and sign it out."
    const val onlyDevice = "You’re only signed in on this phone."
    const val unverified = "Couldn’t verify the device list."
    const val androidPhone = "Android phone"
    const val tablet = "iPad"
    const val iphone = "iPhone"
    const val phone = "Phone"
    const val edge = "Edge"
    const val firefox = "Firefox"
    const val chrome = "Chrome"
    const val safari = "Safari"
    const val browser = "Web browser"
    const val android = "Android"
    const val windows = "Windows"
    const val mac = "Mac"
    const val linux = "Linux"
    const val refreshBeforeRetry = "Refresh signed-in devices before trying again."
    const val unconfirmed = "Couldn’t confirm sign-out. Refresh signed-in devices."
    const val refresh = "Refresh signed-in devices to continue."
    const val rateLimited = "Too many requests. Review this device before trying again."
    const val listChanged = "The device list changed. Review it before signing out a device."

    fun browserOn(browser: String, system: String) = "$browser on $system"

    fun signedIn(time: String) = "Signed in $time"

    fun lastActive(time: String) = "Last active $time"

    fun signedOut(name: String) = "$name signed out."
}
