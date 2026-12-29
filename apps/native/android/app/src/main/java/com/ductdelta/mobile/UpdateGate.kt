package com.ductdelta.mobile

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalUriHandler

@Composable
fun FieldModel.UpdateGate() {
    val store = playStoreURL(BuildConfig.PLAY_STORE, BuildConfig.APPLICATION_ID)
    Heading(UpdateStrings.title)
    Copy(UpdateStrings.instructions)
    if (signedIn) {
        val work = workspace.updateWork
        if (work == null) Alert(UpdateStrings.checkFailed)
        else {
            Copy(work.description, Ink, 17, true)
            val saved = work.savedAt(zone)
            if (saved.isNotEmpty()) Copy(UpdateStrings.lastSave(saved), Muted, 15)
        }
    }
    if (store != null) {
        val opener = LocalUriHandler.current
        Action(UpdateStrings.googlePlay) {
            runCatching { opener.openUri(store) }
                .onFailure { error = UpdateStrings.googlePlayFailed }
        }
    } else Copy(UpdateStrings.askAdmin)
    if (signedIn)
        Action(UpdateStrings.retry, primary = store == null, enabled = !busy) {
            perform { refresh() }
        }
}
