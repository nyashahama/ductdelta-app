package com.ductdelta.mobile

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.runtime.*
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlin.math.abs

@Composable
fun RepairChart(source: RepairEvidence, after: Double?) {
    val range = meterScale(source.card.obj("expected"), source.unit, after)
    val axis = RepairAxis(source.before, after, range)
    val tint = range?.verdict?.tint ?: MeterBlue
    Panel(Navy) {
        Kicker(ReadingStrings.repairCheck(source.card.int("step")), Mint)
        Heading(source.title, 21, White)
        if (range != null && axis.reference != null)
            Copy(ReadingStrings.expected(range.expected(source.spec.label)), White, 15)
        RepairBar(ReadingStrings.before, source.before, source.spec.label, axis, MeterBlue)
        if (after != null) {
            RepairBar(ReadingStrings.after, after, source.spec.label, axis, tint)
            if (range != null && axis.reference != null)
                Copy(
                    if (range.tolerance == null) ReadingStrings.reference
                    else range.comparison(source.spec.label),
                    tint,
                    16,
                    true,
                )
        }
    }
}

@Composable
private fun RepairBar(label: String, value: Double, unit: String, axis: RepairAxis, color: Color) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Copy(label + " · " + plainNumber(value) + " " + unit, White, 17, true)
        Canvas(Modifier.fillMaxWidth().height(18.dp)) {
            val top = 8.dp.toPx()
            val height = size.height - top
            val origin = axis.origin * size.width
            val end = axis.position(value) * size.width
            val radius = CornerRadius(height / 2)
            drawRoundRect(White.copy(alpha = 0.17f), Offset(0f, top), Size(size.width, height), radius)
            drawRoundRect(color, Offset(minOf(origin, end), top), Size(abs(end - origin), height), radius)
            if (origin > 0f)
                drawLine(White, Offset(origin, top), Offset(origin, size.height), 1.dp.toPx())
            axis.reference?.let { reference ->
                val stroke = 2.dp.toPx()
                fun mark(fraction: Float) =
                    maxOf(stroke / 2, minOf(size.width - stroke / 2, size.width * fraction))
                val left = mark(reference.start)
                val right = mark(reference.endInclusive)
                val bottom = 6.dp.toPx()
                drawLine(White, Offset(left, bottom), Offset(left, stroke), stroke)
                drawLine(White, Offset(left, stroke), Offset(right, stroke), stroke)
                drawLine(White, Offset(right, stroke), Offset(right, bottom), stroke)
            }
        }
    }
}

@Composable
fun FieldModel.ReadingCheck(source: RepairEvidence) {
    val entered = field("after")
    val value = source.spec.parse(entered)
    RepairChart(source, value)
    Input("after", ReadingStrings.afterRepair(source.spec.label), ReadingStrings.optional)
    if (value != null && value !in source.spec.normal && field("confirmAfter") != entered) {
        if (reportWarnings.none { it.field == "after" }) Alert(ReadingStrings.unusualFollowUp)
        Action(ReadingStrings.unusualTitle, false) { set("confirmAfter", entered) }
    } else if (value == null && entered.isNotEmpty() && reportWarnings.none { it.field == "after" })
        Alert(source.spec.invalidEntry(entered).explanation)
    if (entered.isNotEmpty())
        Link(ReadingStrings.remove, Icons.Default.Close) {
            set("previousAfter", entered)
            set("after", "")
            set("confirmAfter", "")
        }
    else if (field("previousAfter").isNotEmpty())
        Link(ReadingStrings.restore, Icons.Default.Refresh) {
            set("after", field("previousAfter"))
            set("previousAfter", "")
        }
}

@Composable
fun FieldModel.ReportActions() {
    val context = LocalContext.current
    val messages = ReportHandoff(record, evidence)
    val office = messages.text(false, workspace.offline)
    val update = messages.text(true, workspace.offline)
    if (update != null) {
        Panel {
            Heading(PlanStrings.customerUpdate, 21)
            HandoffText(update, CopyTarget.CUSTOMER)
            Copy(PlanStrings.reviewSharing, Muted, 15)
            Action(PlanStrings.copy, enabled = !busy) { copyReport(true) { copyLocally(context, it) } }
            copyResult?.messageFor(CopyTarget.CUSTOMER)?.let { CopyStatus(it) }
        }
    } else {
        Heading(PlanStrings.customerUpdate, 21)
        if (messages.current == false) Copy(OfficeStrings.earlier)
        else if (workspace.offline) Copy(OfficeStrings.reconnect)
        else Copy(OfficeStrings.unverifiedVisit)
    }
    if (office != null) {
        var expanded by remember(record.id, record.int("version")) { mutableStateOf(false) }
        Link(OfficeStrings.notesTitle, expanded = expanded, enabled = !busy) {
            expanded = !expanded
            if (!expanded) copyResult = null
        }
        if (expanded) {
            HandoffText(office, CopyTarget.OFFICE)
            Action(ReportStrings.copyOffice, primary = false, enabled = !busy) {
                copyReport(false) { copyLocally(context, it) }
            }
            copyResult?.messageFor(CopyTarget.OFFICE)?.let { CopyStatus(it) }
        }
    } else Copy(OfficeStrings.unavailable)
}

@Composable
internal fun CopyStatus(message: String) {
    Copy(message, OnSecondary, 16, true, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
}
