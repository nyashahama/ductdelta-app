package com.ductdelta.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException

// One observer follows the selected work order, even while switching tabs.
@Composable
fun FieldModel.ObserveDay() {
    val owner = LocalLifecycleOwner.current
    val check = dayCheck
    LaunchedEffect(check) { if (check != null) checkSavedDay(check) }
    LaunchedEffect(owner, dayGeneration) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            try {
                watchDay()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                streamFailed(e)
            }
        }
    }
}

// A decorative arrow can only follow the title if its full 24 dp icon
// and 10 dp gap fit. Keep the entire label when text scales up.
internal fun showDayArrow(remainingWidth: Float) = remainingWidth >= 34f

@Composable
fun FieldModel.DayDock(inList: Boolean = false, tight: Boolean = false) {
    val margin = if (inList) 0.dp else 16.dp
    val resume = dayAction
    if (resume == null) {
        dayReceipt?.let { receipt ->
            Box(
                Modifier.widthIn(max = 680.dp)
                    .fillMaxWidth()
                    .padding(horizontal = margin, vertical = 5.dp)
            ) {
                Link(receipt.title, Icons.Default.CheckCircle, DayStrings.todayReport) {
                    go(Page.REPORT, receipt.link.id, receipt.link.job)
                }
            }
        }
        return
    }
    val next = resume.action
    val draft = dayDetails(next, resume.visit)
    val context = joined(resume.preview, draft)
    val forward = Icons.AutoMirrored.Filled.ArrowForward
    Box(
        Modifier.widthIn(max = 680.dp)
            .fillMaxWidth()
            .padding(horizontal = margin, vertical = if (tight) 3.dp else 6.dp)
    ) {
        if (route.page == Page.DAY) {
            Button(
                { perform { open(next.route) } },
                Modifier.fillMaxWidth().heightIn(min = 60.dp).semantics {
                    stateDescription = joined(resume.title, context)
                },
                enabled = !busy,
                shape = rounded,
                colors =
                    ButtonDefaults.buttonColors(
                        containerColor = if (resume.stopped) Red else Blue,
                        contentColor = White,
                        disabledContainerColor = Sunken,
                        disabledContentColor = Muted,
                    ),
            ) {
                Copy(next.title, LocalContentColor.current, 17, true, textAlign = TextAlign.Center)
                // The list can scroll a different work order directly above this button.
                // Keep the full action first, then a complete reference, then the arrow.
                resume.orderReference?.let { order ->
                    BoxWithConstraints {
                        val text = " · $order"
                        val style =
                            LocalTextStyle.current.copy(
                                fontFamily = Mono,
                                fontSize = 14.sp,
                                letterSpacing = 0.sp,
                                lineHeight = 20.sp,
                            )
                        if (rememberTextMeasurer().measure(text, style).size.width <= constraints.maxWidth) {
                            // stateDescription already includes the reference and site.
                            Text(text, Modifier.clearAndSetSemantics {}, style = style, softWrap = false)
                        }
                    }
                }
                BoxWithConstraints {
                    if (showDayArrow(maxWidth.value)) {
                        Icon(forward, null, Modifier.padding(start = 10.dp).size(24.dp))
                    }
                }
            }
        } else {
            val color = if (resume.stopped) Red else OnSecondary
            Row(
                Modifier.fillMaxWidth()
                    .background(if (resume.stopped) DangerSurface else Sky, rounded)
                    .clickable(enabled = !busy, role = Role.Button) { perform { open(next.route) } }
                    .semantics { stateDescription = context }
                    .heightIn(min = 56.dp)
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        resume.title,
                        fontFamily = Face,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = color,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Copy(next.title, color, 15)
                }
                Icon(forward, null, tint = color)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FieldModel.ActiveDay(job: Record, label: WorkLabel?) {
    val unit = job.obj("asset")
    val identity = visitUnit(unit)
    val overview = dayAction
    Panel(Navy) {
        Column(
            Modifier.fillMaxWidth().clickable(
                role = Role.Button,
                onClickLabel = DayStrings.openAssigned,
            ) {
                go(Page.JOB, job.id)
            },
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            // Give the order and status their full line. At larger sizes
            // the chevron used to push just "progress" onto another row.
            Kicker(joined(job.str("external_ref"), DayStrings.inProgress), Mint)
            Row(verticalAlignment = Alignment.CenterVertically) {
                val size = if (identity.title.length > 32) 21 else 26
                Text(
                    identity.title,
                    Modifier.weight(1f).semantics { heading() },
                    color = White,
                    fontSize = size.sp,
                    fontFamily = Face,
                    fontWeight = FontWeight.SemiBold,
                    lineHeight = (size + 5).sp,
                    letterSpacing = (-0.8).sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = White)
            }
            val context = dayContext(job, label, includeAddress = false)
            if (context.isNotEmpty()) {
                val spoken = dayContext(job, label, includeAddress = false, spoken = true)
                Copy(context, Sky, 15, true, Modifier.clearAndSetSemantics { contentDescription = spoken })
            }
        }
        if (overview != null) {
            if (overview.stopped) Alert(DayStrings.safetyStop, true)
            overview.warnings.forEach { Alert(it) }
            if (overview.preview.isNotEmpty() && !overview.stopped) {
                Box(
                    Modifier.fillMaxWidth()
                        .clickable(role = Role.Button, onClickLabel = DayStrings.openDiagnosis) {
                            go(Page.VISIT, overview.visit.id, job.id)
                        }
                        .heightIn(min = 48.dp)
                        // Keep space inside the target when the step wraps.
                        .padding(vertical = 6.dp),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    Copy(overview.preview, Mint, 17, true)
                }
            }
            Copy(dayDetails(overview.action, overview.visit), White, 16, true)
            if (overview.action.route.page == Page.REPAIR)
                Copy(DraftStrings.repair, White, 16, true)
            val last = workspace.daySavedTime(overview)
            if (last.isNotEmpty()) Copy(CommonStrings.savedAt(last), Sky, 14)
        } else if (dayFailed) {
            Copy(DayStrings.visitUnavailable, White, 15)
            Action(DayStrings.retryVisit, false) { dayGeneration++ }
        }
        Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
            val issue = singleLine(job.str("reported_fault"))
            if (issue.isNotEmpty())
                Text(
                    issue, color = White, fontFamily = Face, fontSize = 16.sp, lineHeight = 22.sp,
                    maxLines = 2, overflow = TextOverflow.Ellipsis,
                )
            FlowRow(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(14.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Copy(singleLine(unit.str("site_address")), Sky, 14)
                workspace.manuals.state.summary(unit)?.let { Copy(DayStrings.manual(it), Sky, 14) }
            }
        }
    }
}
