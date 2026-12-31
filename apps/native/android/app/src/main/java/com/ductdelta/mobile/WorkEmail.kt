package com.ductdelta.mobile

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.*
import kotlinx.coroutines.flow.drop

// Keep a single editor mounted across keyboard and error transitions so
// selection, autofill and the IME connection survive a change of padding.
@Composable
fun FieldModel.WorkEmail(insets: SignInInsets, brief: Boolean, hint: String) {
    val editor = signInInput.editor
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    var focused by remember { mutableStateOf(false) }
    // Read edits directly from the editor for Send and Done. Observing
    // them here only clears feedback, never copies the address for login.
    LaunchedEffect(editor) {
        snapshotFlow { editor.text.toString() }.drop(1).collect {
            if (editor === signInInput.editor && !busy) error = ""
        }
    }
    val submit = inputEdits.onSubmit {
        keyboard?.hide()
        focus.clearFocus()
        login()
    }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (!brief) Copy(SignInStrings.email, Ink, 15, true)
        BasicTextField(
            editor,
            modifier =
                Modifier.fillMaxWidth()
                    .onFocusChanged { focused = it.isFocused }
                    .semantics {
                        contentDescription = SignInStrings.email
                        contentType = ContentType.EmailAddress
                    },
            enabled = !busy,
            lineLimits = TextFieldLineLimits.SingleLine,
            textStyle =
                TextStyle(
                    fontFamily = Face,
                    fontSize = 17.sp,
                    lineHeight = 23.sp,
                    letterSpacing = (-0.25).sp,
                    color = Ink,
                ),
            cursorBrush = SolidColor(Blue),
            keyboardOptions =
                KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Done),
            onKeyboardAction = { submit() },
            decorator = { field ->
                Box(
                    Modifier.fillMaxWidth()
                        .heightIn(min = 56.dp)
                        .border(
                            if (focused) 2.dp else 1.dp,
                            if (focused) Blue else StrongBorder,
                            RoundedCornerShape(14.dp),
                        )
                        .padding(horizontal = insets.email.dp, vertical = if (brief) 8.dp else 14.dp),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    if (editor.text.isEmpty())
                        Copy(if (brief) SignInStrings.email else hint, Muted, 16)
                    field()
                }
            },
        )
    }
}
