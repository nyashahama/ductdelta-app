package com.ductdelta.mobile

import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp

/** Wrap between identifiers before the platform line breaker can split S/N. */
@Composable
internal fun VisitUnitCaption(identity: UnitIdentity) {
    val caption = identity.caption
    if (caption.isEmpty()) return
    VisitCaption(
        caption,
        identity.stackedCaption,
        style =
            LocalTextStyle.current.copy(
                color = Ink,
                fontFamily = Face,
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = (-0.25).sp,
                lineHeight = 21.sp,
            ),
        modifier = Modifier.clearAndSetSemantics { contentDescription = identity.spoken },
    )
}

/** Try the complete line at the active font scale before breaking at the label. */
@Composable
internal fun VisitCaption(
    inline: String,
    stacked: String,
    style: TextStyle,
    modifier: Modifier = Modifier,
    maxLines: Int = Int.MAX_VALUE,
) {
    BoxWithConstraints(modifier) {
        val line = rememberTextMeasurer().measure(inline, style, maxLines = 1, constraints = constraints)
        Text(
            if (line.hasVisualOverflow) stacked else inline,
            style = style,
            maxLines = maxLines,
            overflow = if (maxLines == Int.MAX_VALUE) TextOverflow.Clip else TextOverflow.Ellipsis,
        )
    }
}
