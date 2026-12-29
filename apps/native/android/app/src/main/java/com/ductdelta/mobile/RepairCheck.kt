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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlin.math.abs

@Composable
fun RepairChart(source: RepairEvidence, after: Double?) {
    val range = meterScale(source.card.obj("expected"), source.unit, after)
    val maximum =
        maxOf(
            abs(source.before),
            abs(after ?: 0.0),
            abs(range?.target ?: 0.0) + (range?.tolerance ?: 0.0),
            0.001,
        )
    val signed = source.before < 0 || (after ?: 0.0) < 0
    val tint = range?.verdict?.tint ?: MeterBlue
    Panel(Navy) {
        Kicker(ReadingStrings.repairCheck(source.card.int("step")), Mint)
        Heading(source.title, 21, White)
        val bars =
            listOf(
                Triple(ReadingStrings.before, source.before, MeterBlue),
                Triple(ReadingStrings.after, after, tint),
            )
        for ((label, value, color) in bars) {
            if (value == null) continue
            Copy(label + " · " + plainNumber(value) + " " + source.spec.label, White, 17, true)
            Canvas(Modifier.fillMaxWidth().height(10.dp)) {
                val origin = if (signed) size.width / 2 else 0f
                val length = abs(value / maximum).toFloat() * (size.width - origin)
                val radius = CornerRadius(size.height / 2)
                drawRoundRect(White.copy(alpha = 0.17f), cornerRadius = radius)
                drawRoundRect(
                    color,
                    topLeft = Offset(if (value < 0) origin - length else origin, 0f),
                    size = Size(length, size.height),
                    cornerRadius = radius,
                )
                if (signed) drawLine(White, Offset(origin, 0f), Offset(origin, size.height))
            }
        }
        if (range != null) {
            Copy(ReadingStrings.expected(range.expected(source.spec.label)), White, 15)
            if (after != null)
                Copy(
                    if (range.tolerance == null) ReadingStrings.reference
                    else range.comparison(source.spec.label),
                    tint, 16, true,
                )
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
