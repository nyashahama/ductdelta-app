package com.ductdelta.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialogDefaults
import androidx.compose.material3.BasicAlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Keep the whole decision reachable in a short window. Material's fixed title and action slots can
 * otherwise leave no height for the warning.
 */
@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
@Composable
internal fun FieldAlert(
    onDismissRequest: () -> Unit,
    title: @Composable () -> Unit,
    text: @Composable () -> Unit,
    confirmButton: @Composable () -> Unit,
    dismissButton: (@Composable () -> Unit)? = null,
    review: Boolean = false,
) {
    BasicAlertDialog(onDismissRequest = onDismissRequest) {
        DimWorkspace()
        BoxWithConstraints(Modifier.fillMaxWidth().clip(AlertDialogDefaults.shape).background(White)) {
            // Reserve room for the two wrapping report choices and several lines
            // of detail. In a very short window the whole decision scrolls.
            val line = with(LocalDensity.current) { 22.sp.toDp() }
            val pin = review && maxWidth >= 240.dp && maxHeight >= 112.dp + line * 8
            val scroll = rememberScrollState()
            Column(if (pin) Modifier else Modifier.verticalScroll(scroll)) {
                val body = if (pin) Modifier.weight(1f, fill = false).verticalScroll(scroll) else Modifier
                Column(body.fillMaxWidth().padding(20.dp)) {
                    title()
                    Spacer(Modifier.height(12.dp))
                    text()
                }
                val divided = pin && (scroll.canScrollForward || scroll.canScrollBackward)
                if (divided) HorizontalDivider(color = Border)
                // Keep the safe choice first, even when the second occupies its own line.
                FlowRow(
                    Modifier.fillMaxWidth()
                        .padding(start = 20.dp, end = 20.dp, top = if (divided) 8.dp else 0.dp, bottom = 16.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    dismissButton?.invoke()
                    confirmButton()
                }
            }
        }
    }
}

@Composable
internal fun AlertChoice(
    label: String,
    modifier: Modifier = Modifier,
    danger: Boolean = false,
    choose: () -> Unit,
) {
    TextButton(choose, modifier.heightIn(min = 48.dp), contentPadding = PaddingValues(8.dp)) {
        Copy(label, if (danger) Red else Blue, bold = true, textAlign = TextAlign.Center)
    }
}
