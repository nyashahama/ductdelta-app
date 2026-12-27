package com.ductdelta.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.HorizontalDivider
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import org.json.JSONArray

val serviceResults =
    listOf("restored" to "Repaired and checked", "unverified" to "Unable to verify")

private fun FieldModel.reportBody(edit: Boolean): Record {
    val result = field("result")
    val checked = validatedReport(edit)
    checked.warnings.firstOrNull()?.let { throw ServiceError(0, it.message) }
    val rows = checked.rows
    val notes = checked.notes
    val codes = checked.codes
    val parts = JSONArray()
    val gas = JSONArray()
    fun number(name: String) =
        amount(field(name))?.takeIf {
            it <= (if (name.startsWith("qty")) 99_999_999.99 else 999_999.99)
        } ?: throw ServiceError(0, "Enter a valid quantity with up to two decimal places.")
    for (i in rows.parts) {
        parts.put(
            obj(
                "part_number" to field("part$i"),
                "description" to field("desc$i").ifEmpty { null },
                "quantity" to number("qty$i"),
            )
        )
    }
    for (i in rows.gas) {
        gas.put(
            obj(
                "refrigerant" to field("type$i").uppercase(),
                "charged_lb" to number("charged$i"),
                "recovered_lb" to number("recovered$i"),
            )
        )
    }
    val body =
        obj(
            "root_cause" to required("root_cause", "the confirmed cause"),
            "action" to required("action", "the completed work"),
            "notes" to notes,
            "service_result" to result,
            "parts_used" to parts,
            "refrigerant" to gas,
            "fault_codes" to JSONArray(codes),
        )
    if (!edit) {
        body
            .put("id", uuid7())
            .put(
                "accepted_brain_conclusion",
                field("accepted") == "yes" &&
                    field("root_cause") == acceptedCause(results) &&
                    field("proposal") == field("root_cause"),
            )
        if (field("symptom").isNotBlank()) body.put("symptom", field("symptom"))
        else if (
            record.str("reported_fault").isBlank() &&
                record.obj("session").str("status") !in listOf("active", "concluded")
        )
            throw ServiceError(0, "Enter the symptom.")
    }
    return body
}

fun FieldModel.prefill(report: Record) {
    fields = reportEditFields(report, evidence)
}

@Composable
private fun FieldModel.ReportUnitLabel() {
    val closing = route.page == Page.REPAIR
    val asset = if (closing) record.obj("asset") else reportEquipment
    if (asset.id.isNotEmpty() && asset.id == record.str("asset_id")) {
        val unit = visitUnit(asset)
        SelectionContainer {
            androidx.compose.foundation.layout.Column {
                Kicker(
                    joined(if (closing) record.str("external_ref") else "", asset.str("site_name"))
                )
                Copy(unit.equipment, Ink, 19, true)
                if (unit.serial.isNotEmpty()) Copy("S/N " + unit.serial, Ink, 16)
            }
        }
    } else if (!closing) Copy("Original unit details unavailable.", Muted, 15)
}

@Composable
private fun FieldModel.EarlierDraftReview(review: EarlierRepair) {
    Heading("Earlier repair draft", 26)
    if (review.sameUnit) ReportUnitLabel()
    Copy(review.message)
    if (review.text.isNotEmpty()) Panel(Mist) { SelectionContainer { Copy(review.text, Ink) } }
    if (review.canMove)
        key(review) {
            Confirm(
                "Use earlier draft",
                "Move this work to the current diagnosis? Choose the service result again before saving. Nothing will be sent.",
            ) {
                perform {
                    val next = workspace.adoptEarlierRepair(review)
                    open(next, replace = true)
                }
            }
        }
    else if (review.currentDraft)
        Action("Open current draft") { perform { open(review.target, replace = true) } }
    Action("View job", false) { go(Page.JOB, review.source.id) }
    if (review.source == review.target)
        Link("Manage saved drafts", Icons.AutoMirrored.Filled.List) { go(Page.DRAFTS) }
}

@Composable
fun FieldModel.Repair() {
    val id = route.id
    if (route.page == Page.REPAIR && !repairReady) {
        val review = if (record.id == route.id) workspace.earlierRepair(route) else null
        if (review != null) EarlierDraftReview(review)
        else if (busy) Copy("Checking visit history…")
        else Action("Check visit again") { perform { load() } }
        return
    }
    val edit = route.page == Page.EDIT
    val result = confirmedResult(record, evidence)
    if (route.page == Page.REPORT) {
        val earlier = record.opt("current_for_job") == false
        Kicker(
            joined(
                if (earlier) "Earlier visit" else "Confirmed",
                reportLinks?.source?.label.orEmpty(),
                format(record.str("confirmed_at")),
            )
        )
        Heading(record.str("root_cause"), 27)
        ReportUnitLabel()
        Copy(record.str("symptom"))
        val check = serviceCheck(record.str("notes"), evidence)
        evidence?.let { RepairChart(it, check.after) }
        Panel {
            Kicker("Work performed")
            Copy(record.str("action"), Ink, 18, true)
            Copy(serviceResults.toMap()[result].orEmpty(), Blue, 16, true)
            if (check.verification.isNotEmpty()) Copy("Verification: " + check.verification, Ink)
            Copy(check.notes)
            Copy(record.strings("fault_codes").joinToString(", "))
            record.rows("parts_used").forEach {
                Copy(
                    joined(
                        it.str("part_number"),
                        it.str("description"),
                        "× ${it.optDouble("quantity")}",
                    )
                )
            }
            record.rows("refrigerant").forEach {
                Copy(
                    "${it.str("refrigerant")} · recovered ${it.optDouble("recovered_lb")} lb · charged ${it.optDouble("charged_lb")} lb"
                )
            }
        }
        val review = ReviewDecision(record)
        androidx.compose.foundation.layout.Column {
            Kicker("Review outcome")
            Copy(review.label, Ink, 17, true)
            review.reviewedAt?.let { Copy("Reviewed · " + format(it, "d MMM yyyy")) }
            review.teamNote?.let { note ->
                Kicker("Note for technicians")
                SelectionContainer { Copy(note, Ink) }
            }
        }
        if (workspace.editLinkIssue(record, route) == null)
            Link("Edit report", Icons.Default.Edit) {
                go(Page.EDIT, id, record.str("asset_id"), record.int("version"))
            }
        ReportActions()
        if (record.str("session_id").isNotEmpty()) {
            if (
                results.id == record.str("session_id") &&
                    results.str("job_id") == record.str("job_id")
            ) {
                Link("Visit log", Icons.AutoMirrored.Filled.List) {
                    go(Page.LOG, record.str("session_id"), record.str("job_id"))
                }
            } else if (workspace.offline) Copy("Reconnect to check the visit log.")
            else {
                Copy("The visit log is unavailable.")
                Action("Check visit log", false) { perform { prepareReport() } }
            }
        }
        HistoryLinks()
        return
    }
    if (edit && editProblem.isNotEmpty()) {
        val changed = competingEdit.id.isNotEmpty() || record.int("version") != route.version
        Heading(if (changed) "Report changed" else "Review your edits")
        Alert(editProblem)
        if (fields.isNotEmpty()) {
            val unsaved = editSummary(fields, evidence)
            SelectionContainer { Copy(unsaved, Ink) }
            ClipboardAction("Copy edits", unsaved)
        }
        if (competingEdit.id.isNotEmpty()) {
            Panel(Mist) {
                SelectionContainer { Copy(savedReportSummary(competingEdit, evidence), Ink) }
            }
        }
        Action("View latest report") { perform { open(reportDestination, replace = true) } }
        if (fields.isNotEmpty())
            Action("Discard edits", primary = false, danger = true) { showDiscard = true }
        return
    }
    if (
        record.int("version") != route.version ||
            route.context != record.str("asset_id") ||
            route.context.isBlank()
    ) {
        Alert("The record changed. Review the new version before saving.")
        Copy(joined(field("root_cause"), field("action"), field("notes")))
        return
    }
    if (!edit) EarlierSafety()
    ReportUnitLabel()
    if (!edit) {
        val prompt = repairPrompt
        val typing = LocalTypingHeight.current > 0
        Copy(
            if (typing) prompt.typingStatus else prompt.status,
            if (draftWriteFailed) Red else Muted,
            15,
            modifier =
                if (typing && prompt.status.isNotEmpty())
                    Modifier.clearAndSetSemantics { contentDescription = prompt.status }
                else Modifier,
        )
        val issue = reportSymptom(record, results, fields)
        if (issue.reference.isNotEmpty()) {
            Kicker(issue.label)
            VisitSymptom(issue.reference, false)
        }
        if (issue.editable) Input("symptom", "Symptom", issue.hint, lines = 2)
        if (stopped)
            Alert(
                "Safety concern reported. Do not perform the disputed check. Record only your own findings.",
                true,
            )
        if (field("_original").isNotEmpty())
            Alert("The evidence changed. Review your own work and choose the service result again.")
        if (results.flag("missing"))
            Alert("Visit evidence is unavailable. Only your own findings can be used.")
        if (field("result") != "unverified") RepairPlan()
        val accepted = acceptedCause(results)
        if (
            accepted != null &&
                !stopped &&
                !missingStep(results) &&
                (field("root_cause") != accepted || field("accepted") != "yes")
        ) {
            Confirm(
                "Use accepted cause",
                "Replace the current cause with the one you accepted in this visit?",
            ) {
                set("root_cause", accepted)
                set("proposal", accepted)
                set("accepted", "yes")
            }
        }
    }
    Input("root_cause", "Confirmed cause", "What did you find?", 2)
    Input("action", "Work performed", "What did you do?", 3)
    Copy(
        "This can appear in the customer update. Put technical details in private service notes.",
        size = 15,
    )
    val source = evidence
    if (source != null) ReadingCheck(source)
    else if (field("after").isNotEmpty())
        ReportGroup("after") {
            Alert(
                "The follow-up reading has no matching check. Remove it or review the original unit.",
                true,
            )
            Action("Remove reading", false) { set("after", "") }
        }
    Heading("Service at visit", 21)
    if (field("_previousVerification").isNotBlank()) {
        Copy("Previous check for reference", Ink, 16, true)
        Copy(field("_previousVerification"))
        Copy("Confirm the service result again before saving.")
    }
    ReportGroup("result") {
        Options(serviceResults, field("result")) { set("result", it) }
        reportWarnings.firstOrNull { it.field == "result" }?.let { Alert(it.message, true) }
    }
    if (field("result") == "restored")
        Input("restored", "How did you verify service?", "Test performed and result", 2)
    if (field("result") == "unverified") {
        Input("unverified", "Why couldn’t you verify service?", lines = 2)
        if (!edit) {
            Alert(
                "Closing this job ends any active follow-up. Keep it open if another visit is needed."
            )
            RepairPlan()
        }
    }
    RepairDisclosure(RepairSection.CODES) { FaultCodes() }
    Supplies()
    Input("notes", "Private service notes", lines = 3)
    Copy("Visible to your team. Excluded from the customer update.", size = 15)
    if (!edit && repairPrompt.canKeepOpen) Action("Keep job open", false) { back() }
}

// Place the confirmation outside the scroll view, including while the IME
// resizes it. The dialog must survive the keyboard closing on the first tap.
@Composable
fun FieldModel.ReportFooter(typing: Boolean, brief: Boolean, tight: Boolean) {
    val action = reportAction(route, record, repairReady, editProblem, editChanged, actionWait)
    if (action == ReportAction.HIDDEN) return
    val shown = route
    val label = if (action == ReportAction.CLOSE) repairPrompt.label else "Save edits"
    val short =
        if (!brief) null else if (action == ReportAction.CLOSE) repairPrompt.shortLabel else "Save"
    val confirmation =
        if (action == ReportAction.CLOSE) repairPrompt.confirmation
        else "Check the equipment, work and service result before submitting."
    HorizontalDivider(color = Border)
    Row(
        Modifier.widthIn(max = 680.dp)
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = if (tight) 2.dp else 6.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (!typing && action in listOf(ReportAction.SAVE, ReportAction.WAITING)) {
            Box(Modifier.weight(1f)) {
                Action("Cancel", primary = false, enabled = !busy) { back() }
            }
        }
        Box(Modifier.weight(1.45f)) {
            when {
                action == ReportAction.DONE && !typing ->
                    Action("Done", enabled = !busy) { leaveEditor() }
                action == ReportAction.WAITING -> {
                    val wait = "Save in " + actionWait + "s"
                    Action(wait, enabled = false, shortLabel = if (brief) wait else null) {}
                }
                busy || action == ReportAction.DONE ->
                    Action(label, enabled = false, shortLabel = short) {}
                else ->
                    key(label) {
                        Confirm(
                            label,
                            confirmation,
                            shortLabel = short,
                            validate = {
                                route == shown &&
                                    validatedReport(shown.page == Page.EDIT).warnings.isEmpty()
                            },
                        ) {
                            if (
                                route == shown &&
                                    (action != ReportAction.CLOSE || label == repairPrompt.label)
                            )
                                closeOut()
                        }
                    }
            }
        }
    }
}

private fun FieldModel.closeOut() {
    perform {
        val edit = route.page == Page.EDIT
        if (!edit && (route.page != Page.REPAIR || !repairReady))
            throw ServiceError(0, "Check the visit again before saving.")
        val session = record.obj("session")
        val active = session.str("status") in listOf("active", "concluded")
        val id = route.id
        if (edit) {
            val reason = editProblem
            if (reason.isNotEmpty() || actionWait > 0)
                throw ServiceError(0, reason.ifEmpty { "Wait before saving again." })
            if (!editChanged) {
                workspace.saveDraft(route.draft, null)
                clearForm()
                open(reportDestination, replace = true)
                return@perform
            }
        }
        if (
            record.id != route.id ||
                record.str("asset_id") != route.context ||
                record.int("version") != route.version
        )
            throw ServiceError(0, "Review the updated work order before saving.")
        if (!edit) reconcileRepair()
        val fix = reportBody(edit)
        if (edit) {
            if (!flush()) return@perform
            val attempt = workspace.stageEdit(route, record, fields, fix)
            fields = attempt.fields
            val response = workspace.sendEdit(attempt)
            if (route != attempt.route || attempt.generation != workspace.epoch) return@perform
            if (!response.accepted) {
                competingEdit = response.current
                editFailure = response.reason
                return@perform
            }
            clearForm()
            open(reportDestination, replace = true)
            notice = "Report updated"
            return@perform
        }
        val row =
            when {
                active ->
                    change(session.id, "/sessions/${session.id}/close", obj("fix_record" to fix))
                else ->
                    change(
                        id,
                        "/jobs/$id/close",
                        obj(
                            "fix_record" to fix,
                            "expected_asset_id" to route.context,
                            "expected_fix_count" to record.strings("fix_record_ids").size,
                        ),
                    )
            }
        val target = Route(Page.REPORT, fix.id)
        save(listOf(row), if (workspace.offline) Route(Page.SYNC) else target)
    }
}

@Composable
private fun FieldModel.RepairDisclosure(
    section: RepairSection,
    suggested: Boolean = false,
    content: @Composable () -> Unit,
) {
    val open = repairSections.open(section, fields)
    val focus = LocalFocusManager.current
    ReportGroup(section.anchor) {
        Link(
            section.title,
            detail = if (open) "" else section.summary(fields, reportWarnings, suggested),
            expanded = open,
        ) {
            focus.clearFocus()
            repairSections = repairSections.toggle(section, fields)
            focusRequest = if (open) "" else section.anchor
        }
        if (open) content()
    }
}

@Composable
private fun FieldModel.FaultCodes() {
    val codes = ReportCodes(fields)
    codes.codes.forEachIndexed { index, code ->
        Panel {
            Copy(code, Ink, 17, true)
            Link("Remove code " + (index + 1), danger = true) {
                ReportCodes(fields).remove(index).forEach { (name, value) -> set(name, value) }
            }
        }
    }
    fun addCodes() {
        if (field("pendingCode").isEmpty()) return
        repairSections = repairSections.showing(RepairSection.CODES)
        ReportCodes(fields).add().forEach { (name, value) -> set(name, value) }
        focusRequest = "pendingCode"
    }
    Input(
        "pendingCode",
        codes.entryLabel,
        "Separate codes with commas",
        inlineWarning = codes.warning,
        onDone = ::addCodes,
    )
    if (field("pendingCode").isNotEmpty()) {
        Action("Add code", false, Icons.Default.Add, enabled = codes.canAdd, onClick = ::addCodes)
    }
}

@Composable
private fun FieldModel.Supplies() {
    val rows = SupplyRows(fields)
    fun addPart(suggestion: Record? = null) {
        val changes = SupplyRows(fields).addPart(suggestion)
        val count = changes["parts"]?.toIntOrNull() ?: return
        changes.forEach { (key, value) -> set(key, value) }
        focusRequest = (if (suggestion == null) "part" else "qty") + (count - 1)
    }
    val focus = LocalFocusManager.current
    val suggestions =
        if (route.page == Page.REPAIR && !stopped && !missingStep(results) && rows.canAddPart)
            acceptedProposal(results)?.obj("conclusion")?.rows("parts").orEmpty()
        else emptyList()
    RepairDisclosure(RepairSection.PARTS, suggested = suggestions.isNotEmpty()) {
        reportWarnings
            .firstOrNull { it.field == "parts" }
            ?.let { issue -> ReportGroup("parts") { Alert(issue.message, true) } }
        rows.parts.forEachIndexed { offset, i ->
            val suffix = if (rows.parts.size > 1) " " + (offset + 1) else ""
            key("part$i") {
                Panel {
                    Input("part$i", "Part number" + suffix)
                    Input("desc$i", "Description" + suffix, "Optional")
                    Input("qty$i", "Quantity" + suffix, keyboard = KeyboardType.Decimal)
                    Link("Remove part" + suffix, danger = true) {
                        focus.clearFocus()
                        set("removePart$i", "yes")
                    }
                }
            }
        }
        if (rows.canAddPart) {
            if (suggestions.isNotEmpty()) {
                Panel(Sky) {
                    Kicker("Suggested parts")
                    Copy("Add only parts you used and enter the quantity.")
                    for (item in suggestions) Link(
                        "Add " + joined(item.str("part_number"), item.str("description")),
                        Icons.Default.Add,
                    ) {
                        addPart(item)
                    }
                }
            }
            Action("Add part", false, Icons.Default.Add) { addPart() }
        }
    }
    RepairDisclosure(RepairSection.GAS) {
        reportWarnings
            .firstOrNull { it.field == "gas" }
            ?.let { issue -> ReportGroup("gas") { Alert(issue.message, true) } }
        rows.gas.forEachIndexed { offset, i ->
            val suffix = if (rows.gas.size > 1) " " + (offset + 1) else ""
            key("gas$i") {
                Panel {
                    Input("type$i", "Refrigerant" + suffix, "R-410A")
                    Input("charged$i", "Charged (lb)" + suffix, keyboard = KeyboardType.Decimal)
                    Input("recovered$i", "Recovered (lb)" + suffix, keyboard = KeyboardType.Decimal)
                    Link("Remove refrigerant" + suffix, danger = true) {
                        focus.clearFocus()
                        set("removeGas$i", "yes")
                    }
                }
            }
        }
        if (rows.canAddGas)
            Action("Add refrigerant", false, Icons.Default.Add) {
                val type = record.obj("asset").str("refrigerant")
                val changes = SupplyRows(fields).addGas(type)
                val count = changes["gas"]?.toIntOrNull() ?: return@Action
                changes.forEach { (key, value) -> set(key, value) }
                focusRequest = (if (type.isBlank()) "type" else "charged") + (count - 1)
            }
    }
}

@Composable
fun FieldModel.VisitLinks(index: VisitIndex) {
    index.latest?.let { latest ->
        Link("View visit log", Icons.AutoMirrored.Filled.List, latest.detail) {
            go(Page.LOG, latest.id, latest.job)
        }
    }
    val logs = index.earlier
    if (logs.size == 1) {
        val earlier = logs.single()
        Link("Earlier visit log", Icons.AutoMirrored.Filled.List, earlier.detail) {
            go(Page.LOG, earlier.id, earlier.job)
        }
    } else if (logs.size > 1) {
        var expanded by remember(logs) { mutableStateOf(false) }
        Link(
            "Earlier visit logs (" + logs.size + ")",
            if (expanded) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown,
        ) {
            expanded = !expanded
        }
        if (expanded)
            logs.forEach { item ->
                Link(item.detail, Icons.AutoMirrored.Filled.List) {
                    go(Page.LOG, item.id, item.job)
                }
            }
    }
}

@Composable
fun FieldModel.HistoryLinks() {
    val links = reportLinks ?: return
    if (route.page == Page.JOB)
        links.current?.let { report ->
            Link("Service report", Icons.Default.CheckCircle, report.label) {
                go(Page.REPORT, report.id, report.job)
            }
        }
    val older = links.earlier
    if (older.size == 1) {
        val report = older.single()
        Link("Earlier report", Icons.AutoMirrored.Filled.List, report.label) {
            go(Page.REPORT, report.id, report.job)
        }
    } else if (older.size > 1) {
        var expanded by remember(route) { mutableStateOf(false) }
        Link(
            "Earlier reports (" + older.size + ")",
            if (expanded) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown,
        ) {
            expanded = !expanded
        }
        if (expanded)
            older.forEach { report ->
                Link(report.label, Icons.AutoMirrored.Filled.List) {
                    go(Page.REPORT, report.id, report.job)
                }
            }
    }
    if (route.page == Page.REPORT)
        VisitLinks(visitIndex(record.str("job_id"), links.logs, obj(), zone))
    if (links.needsConnection) Copy("Reconnect to open other reports and visit logs.")
}

@Composable
private fun FieldModel.RepairPlan() {
    if (!record.flag("pending") && assignedWork(record, user.id)) {
        Link("Plan a follow-up", Icons.Default.DateRange) {
            go(Page.PLAN, route.id, route.context, route.version)
        }
    }
}
