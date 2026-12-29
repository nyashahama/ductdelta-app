package com.ductdelta.mobile

import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.HorizontalDivider
import androidx.compose.runtime.*

@Composable
private fun UnitDetails(label: String, unit: Record) {
    Kicker(label)
    SelectionContainer {
        androidx.compose.foundation.layout.Column {
            Copy(unit.str("site_name").ifBlank { UnitStrings.missingSite }, Ink, 18, true)
            Copy(unit.str("site_address"))
            Copy(
                listOf(unit.str("manufacturer_text"), unit.str("model_text")).joinToString(" "),
                Ink,
                17,
                true,
            )
            Copy(UnitStrings.serialLabel(unit.str("serial")), Ink)
            Copy(joined(unit.str("refrigerant"), unit.str("voltage")))
        }
    }
}

@Composable
fun FieldModel.MatchingUnit(review: UnitReplacement) {
    var expanded by remember { mutableStateOf(route.id == review.creation.id) }
    var photo by remember { mutableStateOf(false) }
    Link(
        JobStrings.reviewMatch,
        Icons.Default.Build,
        if (expanded) "" else UnitStrings.serialLabel(review.existing.str("serial")),
        expanded = expanded,
    ) {
        expanded = !expanded
        photo = false
    }
    if (!expanded) return
    Copy(UnitStrings.compareExisting)
    UnitDetails(UnitStrings.yourEntry, review.entered)
    HorizontalDivider()
    UnitDetails(UnitStrings.existing, review.existing)
    if (review.siteChanged) Alert(UnitStrings.differentSite)
    if (review.modelChanged) Alert(UnitStrings.differentModel)
    if (review.hasPhoto) {
        Action(
            if (photo) UnitStrings.hidePhoto else UnitStrings.reviewPhoto,
            false,
            if (photo) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown,
        ) {
            photo = !photo
        }
        if (photo) MediaImage(review.creation.id, "", plate = review.approval)
    }
    review.fields?.let {
        Kicker(UnitStrings.reviewRepair)
        Copy(
            if (review.earlierCopy) UnitStrings.copyEarlier else UnitStrings.keepDraft,
            Ink,
            16,
            true,
        )
        SelectionContainer { Copy(editSummary(it, earlier = true), Ink) }
    }
    if (workspace.offline || retrySeconds > 0)
        Copy(if (workspace.offline) UnitStrings.reconnect else UnitStrings.wait)
    else {
        val confirmation =
            listOf(
                    review.destination,
                    UnitStrings.replaceLocal,
                    if (review.hasPhoto) UnitStrings.removeLocalPhoto else "",
                    if (review.fields == null) "" else UnitStrings.keepReport,
                )
                .filter(String::isNotEmpty)
                .joinToString("\n\n")
        Confirm(UnitStrings.useExisting, confirmation) {
            perform {
                val patch = workspace.replaceUnit(review.approval)
                finishSave(listOf(patch), Route(Page.JOB, review.target.id))
            }
        }
    }
    HorizontalDivider()
}
