package com.ductdelta.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.*

// The rail and divider occupy 96 dp. Leave at least 360 dp for the work,
// including a complete safety warning above the pinned review action.
internal fun useNavigationRail(width: Float, height: Float): Boolean =
    width >= 456f && height < 400f

// Allow for the offline banner before connectivity changes. The date and
// job picker each need a 48 dp target above the pinned 60 dp action.
internal fun tightDaySpacing(height: Float, titleLine: Float): Boolean {
    val header = 56f + 48f + 12f
    val rows = 48f + maxOf(48f, titleLine)
    val dock = 60f + 2 * 6f
    return height < header + rows + dock
}

// Keep Review safety stop fixed. When the remaining list cannot fit the
// warning, scroll the header with Day instead. Measure inside system bars.
// The estimate allows for a transient progress line and rounded row heights.
internal fun scrollDayHeader(width: Float, height: Float, line: Float): Boolean {
    val rail = useNavigationRail(width, height)
    val field = if (rail) width - 96f else width
    val top = 56f + 48f + 4f
    val tabs = if (rail) 0f else 90f
    val action = if (field < 360f) 110f else 72f
    val warning = (if (field < 400f) 3 else 2) * line + 24f
    return height < top + tabs + action + warning
}

// Leave room on both sides of New job, the widest of the four labels.
// Measure after the system insets so a side navigation bar counts too.
internal fun compactTabLabels(width: Float): Boolean = width < 388f

@Composable
internal fun FieldModel.FieldFrame(
    showTabs: Boolean,
    covered: Boolean,
    content: @Composable ColumnScope.(scrollHeader: Boolean, available: Dp) -> Unit,
) {
    // Keep the visit's scroll position and open step intact under the editor.
    // An unplaced visit cannot receive touches or accessibility focus.
    val frame =
        if (covered) Modifier.layout { _, bounds -> layout(bounds.minWidth, bounds.minHeight) {} }
        else Modifier
    BoxWithConstraints(frame.fillMaxSize().background(White).safeDrawingPadding().imePadding()) {
        val usableHeight = maxHeight
        val rail = showTabs && useNavigationRail(maxWidth.value, maxHeight.value)
        val shortRail = maxHeight < 240.dp
        val compact = compactTabLabels(maxWidth.value)
        val line = with(LocalDensity.current) { 23.sp.toDp().value }
        val short = showTabs && scrollDayHeader(maxWidth.value, maxHeight.value, line)
        Row(Modifier.fillMaxSize()) {
            if (rail) {
                val scroll =
                    if (shortRail) {
                        Modifier.verticalScroll(rememberScrollState()).height(240.dp)
                    } else Modifier
                Column(
                    Modifier.width(95.dp)
                        .fillMaxHeight()
                        .then(scroll)
                        .padding(horizontal = 6.dp, vertical = 4.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    FieldTabs(Modifier.weight(1f).fillMaxWidth(), rail = true, compact = true)
                }
                VerticalDivider(color = Border)
            }
            Column(
                Modifier.weight(1f).fillMaxHeight(),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                content(short && route.page == Page.DAY, usableHeight)
                if (showTabs && !rail) {
                    HorizontalDivider(color = Border)
                    Row(
                        Modifier.widthIn(max = 680.dp)
                            .fillMaxWidth()
                            .padding(horizontal = 5.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        FieldTabs(
                            Modifier.weight(1f).padding(horizontal = 2.dp),
                            rail = false,
                            compact = compact,
                            short = short,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun FieldModel.FieldTabs(
    modifier: Modifier,
    rail: Boolean,
    compact: Boolean,
    short: Boolean = false,
) {
    val scale = LocalDensity.current.fontScale
    val factor = minOf(scale, if (compact) 1.2f else 1.5f) / scale
    listOf(
            Triple(Page.DAY, Page.DAY.title, Icons.Default.DateRange),
            Triple(Page.LIBRARY, Page.LIBRARY.title, Icons.AutoMirrored.Filled.List),
            Triple(Page.PROFILE, Page.PROFILE.title, Icons.Default.Person),
            Triple(Page.NEW, Page.NEW.title, Icons.Default.Add),
        )
        .forEach { (target, title, icon) ->
            val active = route.page == target
            val newJob = target == Page.NEW
            val color = if (newJob) Blue else if (active) OnSecondary else Muted
            Column(
                modifier
                    .background(if (active) Sky else White, rounded)
                    .then(if (newJob) Modifier.border(1.5.dp, Blue, rounded) else Modifier)
                    .clickable(role = if (newJob) Role.Button else Role.Tab) { go(target) }
                    .semantics { if (!newJob) selected = active }
                    .heightIn(min = if (rail) 48.dp else 60.dp)
                    .padding(vertical = if (rail) 4.dp else 8.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Icon(icon, null, tint = color)
                Text(
                    title,
                    color = color,
                    fontFamily = Face,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = (13f * factor).sp,
                    lineHeight = if (rail || short) (18f * factor).sp else 18.sp,
                    textAlign = TextAlign.Center,
                    maxLines = 1,
                )
            }
        }
}
