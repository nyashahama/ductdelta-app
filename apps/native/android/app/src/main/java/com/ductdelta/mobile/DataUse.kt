package com.ductdelta.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import java.io.IOException

// The same bundled text is available before sign-in and from App details.
@Composable
fun DataUse() {
    var reading by remember { mutableStateOf(false) }
    Link("Data & privacy", Icons.Default.Lock) { reading = true }
    if (!reading) return
    val assets = LocalContext.current.assets
    val sections =
        remember(assets) {
            try {
                assets
                    .open("data-use.txt")
                    .bufferedReader()
                    .use { it.readText() }
                    .trim()
                    .split("\n\n")
                    .map { it.lines() }
                    .filter { it.size == 2 }
            } catch (_: IOException) {
                emptyList()
            }
        }
    Dialog(onDismissRequest = { reading = false }) {
        Column(
            Modifier.fillMaxWidth().background(White, rounded).padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(
                Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(18.dp),
            ) {
                Heading("Data & privacy", 26)
                if (sections.isEmpty())
                    Copy("Contact your company administrator about your work data.")
                for ((title, text) in sections) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Heading(title, 19)
                        Copy(text)
                    }
                }
            }
            Action("Done") { reading = false }
        }
    }
}
