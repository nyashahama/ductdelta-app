package com.ductdelta.mobile

import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.material3.LocalTextStyle
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal class VisitTitle(
    val text: String,
    val style: TextStyle,
    val inset: Dp,
    val separate: Boolean = false,
)

/** Give Back, Visit log, Note and More their full hit areas before fitting the title. */
@Composable
internal fun visitTitle(full: String, windowWidth: Int): VisitTitle {
    val measure = rememberTextMeasurer()
    val density = LocalDensity.current
    // FieldFrame keeps the row inside side navigation bars and display cutouts.
    val safe = WindowInsets.safeDrawing
    val direction = LocalLayoutDirection.current
    val sides = safe.getLeft(density, direction) + safe.getRight(density, direction)
    val room = windowWidth - sides - with(density) { 4 * 48.dp.roundToPx() }
    val normal =
        LocalTextStyle.current.copy(
            color = Ink,
            fontFamily = Face,
            fontWeight = FontWeight.SemiBold,
            fontSize = 18.sp,
            letterSpacing = (-0.25).sp,
            lineHeight = 24.sp,
        )
    fun fits(text: String, style: TextStyle, inset: Dp): Boolean {
        val edge = with(density) { inset.roundToPx() }
        return measure.measure(text, style, softWrap = false).size.width + 2 * edge <= room
    }

    val short = CommonStrings.visit
    if (fits(full, normal, 10.dp)) return VisitTitle(full, normal, 10.dp)
    if (fits(short, normal, 10.dp)) return VisitTitle(short, normal, 10.dp)
    if (fits(short, normal, 0.dp)) return VisitTitle(short, normal, 0.dp)
    val compact = normal.copy(fontSize = 16.sp, letterSpacing = (-0.64).sp, lineHeight = 22.sp)
    if (fits(short, compact, 0.dp)) return VisitTitle(short, compact, 0.dp)
    return VisitTitle(full, normal, 0.dp, separate = true)
}
