package com.ductdelta.mobile

import android.os.Build
import android.view.Window
import android.view.WindowManager.LayoutParams.FLAG_DIM_BEHIND
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider

private val LocalDialogDimming = staticCompositionLocalOf<MutableMap<Window, Float>?> { null }

// Edge-to-edge dialogs can leave dark navigation buttons over a dimmed activity.
// Shade just the workspace so both system bars keep their usual contrast.
@Composable
internal fun DialogHost(content: @Composable () -> Unit) {
    if (Build.VERSION.SDK_INT < 35) {
        content()
        return
    }
    // Observe insets before opening the first dialog.
    val bars = WindowInsets.systemBars
    val windows = remember { mutableStateMapOf<Window, Float>() }
    CompositionLocalProvider(LocalDialogDimming provides windows) {
        Box {
            content()
            if (windows.isNotEmpty()) {
                val light = windows.values.fold(1f) { remaining, dim -> remaining * (1f - dim) }
                Box(
                    Modifier.matchParentSize()
                        .windowInsetsPadding(bars)
                        .background(Color.Black.copy(alpha = 1f - light))
                )
            }
        }
    }
}

@Composable
internal fun DimWorkspace(window: Window? = (LocalView.current.parent as? DialogWindowProvider)?.window) {
    val windows = LocalDialogDimming.current ?: return
    if (window == null) return
    DisposableEffect(window, windows) {
        val attrs = window.attributes
        if ((attrs.flags and FLAG_DIM_BEHIND) != 0) {
            windows[window] = attrs.dimAmount.coerceIn(0f, 1f)
            window.clearFlags(FLAG_DIM_BEHIND)
        }
        onDispose { if (windows.remove(window) != null) window.addFlags(FLAG_DIM_BEHIND) }
    }
}

@Composable
internal fun FieldDialog(
    onDismissRequest: () -> Unit,
    properties: DialogProperties = DialogProperties(),
    content: @Composable () -> Unit,
) {
    Dialog(onDismissRequest, properties) {
        DimWorkspace()
        content()
    }
}
