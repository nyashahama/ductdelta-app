package com.ductdelta.mobile

object UpdateStrings {
    const val title = "Update DuctDelta"
    const val instructions =
        "Install the latest version to continue. Uninstalling the app or clearing its data deletes unsent work."
    const val checkFailed = "Couldn’t check saved work. Keep this app installed."
    const val googlePlay = "Open Google Play"
    const val googlePlayFailed =
        "Couldn’t open Google Play. Ask your company administrator for the latest version."
    const val askAdmin = "Ask your company administrator for the latest version."
    const val retry = "Check access again"

    fun lastSave(time: String) = "Latest recorded save · $time"
}
