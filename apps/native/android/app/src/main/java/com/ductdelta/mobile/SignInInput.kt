package com.ductdelta.mobile

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

internal class SignInInput(private val edits: InputEdits) {
    var editor by mutableStateOf(TextFieldState())
        private set

    var codeSent by mutableStateOf(false)
        private set

    val address
        get() = editor.text.toString().trim()

    fun sent(address: String) = replace(address, verifying = true)

    fun changeEmail() = replace(address, verifying = false)

    fun clear() = replace("", verifying = false)

    // The keyboard may still hold the previous editor. Keep the address
    // accepted by the server separate from any late typing or autofill.
    private fun replace(value: String, verifying: Boolean) {
        edits.reset()
        editor = TextFieldState(value)
        codeSent = verifying
    }
}
