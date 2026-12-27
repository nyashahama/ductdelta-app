package com.ductdelta.mobile

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalUriHandler

@Composable
fun FieldModel.UpdateGate() {
    val store = playStoreURL(BuildConfig.PLAY_STORE, BuildConfig.APPLICATION_ID)
    Heading("Update DuctDelta")
    Copy(
        "Install the latest version to continue. Uninstalling the app or clearing its data deletes unsent work."
    )
    if (signedIn) {
        val work = workspace.updateWork
        if (work == null) Alert("Couldn’t check saved work. Keep this app installed.")
        else {
            Copy(work.description, Ink, 17, true)
            val saved = work.savedAt(zone)
            if (saved.isNotEmpty()) Copy("Latest recorded save · $saved", Muted, 15)
        }
    }
    if (store != null) {
        val opener = LocalUriHandler.current
        Action("Open Google Play") {
            runCatching { opener.openUri(store) }
                .onFailure {
                    error =
                        "Couldn’t open Google Play. Ask your company administrator for the latest version."
                }
        }
    } else Copy("Ask your company administrator for the latest version.")
    if (signedIn)
        Action("Check access again", primary = store == null, enabled = !busy) {
            perform { refresh() }
        }
}
