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
            Copy(unit.str("site_name").ifBlank { "Site name unavailable" }, Ink, 18, true)
            Copy(unit.str("site_address"))
            Copy(
                listOf(unit.str("manufacturer_text"), unit.str("model_text")).joinToString(" "),
                Ink,
                17,
                true,
            )
            Copy("Serial number " + unit.str("serial"), Ink)
            Copy(joined(unit.str("refrigerant"), unit.str("voltage")))
        }
    }
}

@Composable
fun FieldModel.MatchingUnit(review: UnitReplacement) {
    var expanded by remember { mutableStateOf(route.id == review.creation.id) }
    var photo by remember { mutableStateOf(false) }
    Link(
        "Review matching unit",
        Icons.Default.Build,
        if (expanded) "" else "Serial number " + review.existing.str("serial"),
        expanded = expanded,
    ) {
        expanded = !expanded
        photo = false
    }
    if (!expanded) return
    Copy(
        "This serial number is already on file. Check the equipment and location before linking the job."
    )
    UnitDetails("Your entry", review.entered)
    HorizontalDivider()
    UnitDetails("Unit on file", review.existing)
    if (review.siteChanged) Alert("Different site. Linking uses the address on file.")
    if (review.modelChanged) Alert("Different model. Check the nameplate before continuing.")
    if (review.hasPhoto) {
        Action(
            if (photo) "Hide nameplate photo" else "Review nameplate photo",
            false,
            if (photo) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown,
        ) {
            photo = !photo
        }
        if (photo) MediaImage(review.creation.id, "", plate = review.approval)
    }
    review.fields?.let {
        Kicker("Repair to review")
        Copy(
            if (review.earlierCopy)
                "Copy this earlier repair into a draft for the matched unit. The original stays in Saved drafts. Check the copy before sending."
            else "This report will stay on this phone as a draft. Check it before sending.",
            Ink,
            16,
            true,
        )
        SelectionContainer { Copy(editSummary(it, earlier = true), Ink) }
    }
    if (workspace.offline || retrySeconds > 0)
        Copy(
            if (workspace.offline) "Connect to verify and link this unit."
            else "Wait for sync before linking this unit."
        )
    else {
        val confirmation =
            listOf(
                    "Link this job to " +
                        review.existing.str("site_name") +
                        " and replace the unsent unit and its selection?",
                    if (review.hasPhoto) "The local nameplate photo will be removed." else "",
                    if (review.fields == null) "" else "The report will stay in Drafts for review.",
                )
                .filter(String::isNotEmpty)
                .joinToString("\n\n")
        Confirm("Use existing unit", confirmation) {
            perform {
                val patch = workspace.replaceUnit(review.approval)
                finishSave(listOf(patch), Route(Page.JOB, review.target.id))
            }
        }
    }
    HorizontalDivider()
}
