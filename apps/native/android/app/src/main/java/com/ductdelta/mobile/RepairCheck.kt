package com.ductdelta.mobile

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlin.math.abs

private val amber = Color(0xFFFFBB61)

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
    val outside = range?.outside == true
    Panel(Navy) {
        Kicker("Step " + source.card.int("step") + " · Repair check", Mint)
        Heading(source.title, 21, White)
        for ((label, value) in listOf("Before" to source.before, "After" to after)) {
            if (value == null) continue
            Copy(label + " · " + plainNumber(value) + " " + source.spec.label, White, 17, true)
            Canvas(Modifier.fillMaxWidth().height(10.dp)) {
                val origin = if (signed) size.width / 2 else 0f
                val length = abs(value / maximum).toFloat() * (size.width - origin)
                val radius = CornerRadius(size.height / 2)
                drawRoundRect(White.copy(alpha = 0.17f), cornerRadius = radius)
                drawRoundRect(
                    if (label == "Before" || outside) amber else Mint,
                    topLeft = Offset(if (value < 0) origin - length else origin, 0f),
                    size = Size(length, size.height),
                    cornerRadius = radius,
                )
                if (signed) drawLine(White, Offset(origin, 0f), Offset(origin, size.height))
            }
        }
        if (range != null) {
            Copy("Expected " + range.expected(source.spec.label), White, 15)
            if (after != null)
                Copy(range.comparison(source.spec.label), if (outside) amber else Mint, 16, true)
        }
    }
}

@Composable
fun FieldModel.ReadingCheck(source: RepairEvidence) {
    val entered = field("after")
    val value = source.spec.parse(entered)
    RepairChart(source, value)
    Input("after", "After repair (" + source.spec.label + ")", "Optional follow-up reading")
    if (value != null && value !in source.spec.normal && field("confirmAfter") != entered) {
        if (reportWarnings.none { it.field == "after" })
            Alert("This reading is unusual. Check the value and unit.")
        Action("Confirm unusual reading", false) { set("confirmAfter", entered) }
    } else if (value == null && entered.isNotEmpty() && reportWarnings.none { it.field == "after" })
        Alert("Enter a reading within the physical limits for this unit.")
    if (entered.isNotEmpty())
        Link("Remove reading", Icons.Default.Close) {
            set("previousAfter", entered)
            set("after", "")
            set("confirmAfter", "")
        }
    else if (field("previousAfter").isNotEmpty())
        Link("Restore reading", Icons.Default.Refresh) {
            set("after", field("previousAfter"))
            set("previousAfter", "")
        }
}

@Composable
fun FieldModel.ReportActions() {
    val context = LocalContext.current
    val messages = ReportHandoff(record, evidence)
    val office = messages.text(false, workspace.offline)
    Heading("Office notes")
    if (office != null) {
        SelectionContainer { Copy(office) }
        Action("Copy office notes", false) { copyReport(false) { copyLocally(context, it) } }
        copyResult?.messageFor(CopyTarget.OFFICE)?.let { Copy(it, Blue, 16, true) }
    } else Copy("The office summary is unavailable.")
    Heading("Customer update")
    val update = messages.text(true, workspace.offline)
    if (update != null) {
        SelectionContainer { Copy(update) }
        Action("Copy customer update", false) { copyReport(true) { copyLocally(context, it) } }
        copyResult?.messageFor(CopyTarget.CUSTOMER)?.let { Copy(it, Blue, 16, true) }
    } else if (messages.current == false) Copy("This report is from an earlier visit.")
    else if (workspace.offline) Copy("Reconnect to confirm the customer update.")
    else Copy("Couldn’t confirm the current visit. Refresh the report before sharing.")
}
