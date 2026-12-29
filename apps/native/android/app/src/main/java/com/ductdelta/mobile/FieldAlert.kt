package com.ductdelta.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialogDefaults
import androidx.compose.material3.BasicAlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp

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
) {
    BasicAlertDialog(onDismissRequest = onDismissRequest) {
        DimWorkspace()
        Column(
            Modifier.fillMaxWidth()
                .clip(AlertDialogDefaults.shape)
                .background(White)
                .verticalScroll(rememberScrollState())
                .padding(20.dp)
        ) {
            title()
            Spacer(Modifier.height(12.dp))
            text()
            Spacer(Modifier.height(20.dp))
            // Use the measured height of each row when just one label wraps.
            // The safe choice comes first on separate lines and in reading order.
            if (dismissButton == null) Box(Modifier.align(Alignment.End)) { confirmButton() }
            else
                FlowRow(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    dismissButton()
                    confirmButton()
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
