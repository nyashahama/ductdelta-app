package com.ductdelta.mobile

import android.graphics.Color as SystemColor
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.ui.graphics.toArgb

internal fun ComponentActivity.applyFieldBars() {
    // The field workspace stays white even when Android uses night mode.
    val lightBars = SystemBarStyle.light(SystemColor.TRANSPARENT, SystemColor.BLACK)
    // Android 15 can keep pale three-button icons at night even when
    // it reports dark icons. Give those buttons their own backing.
    val navigation =
        if (Build.VERSION.SDK_INT == 35 && resources.configuration.isNightModeActive)
            SystemBarStyle.dark(Navy.toArgb())
        else lightBars
    enableEdgeToEdge(statusBarStyle = lightBars, navigationBarStyle = navigation)
}
