package com.ductdelta.mobile

import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.sp

/** Wrap between identifiers before the platform line breaker can split S/N. */
@Composable
internal fun VisitUnitCaption(identity: UnitIdentity) {
    val caption = identity.caption
    if (caption.isEmpty()) return
    BoxWithConstraints {
        val style =
            LocalTextStyle.current.copy(
                color = Ink,
                fontFamily = Face,
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = (-0.25).sp,
                lineHeight = 21.sp,
            )
        val width = rememberTextMeasurer().measure(caption, style, softWrap = false).size.width
        Text(
            if (width <= constraints.maxWidth) caption else identity.stackedCaption,
            Modifier.clearAndSetSemantics { contentDescription = identity.spoken },
            style = style,
        )
    }
}
