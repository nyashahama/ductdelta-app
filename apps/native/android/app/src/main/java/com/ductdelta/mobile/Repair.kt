package com.ductdelta.mobile

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Icon
import androidx.compose.ui.draw.scale
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.unit.sp
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import org.json.JSONArray

val serviceResults =
    listOf("restored" to ReportStrings.restored, "unverified" to ReportStrings.unverified)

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
        } ?: throw ServiceError(0, ReportStrings.quantityHint)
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
            "root_cause" to required("root_cause", ReportStrings.requiredCause),
            "action" to required("action", ReportStrings.requiredWork),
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
            throw ServiceError(0, ReportStrings.symptomRequired)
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
                if (unit.serial.isNotEmpty()) Copy(UnitStrings.shortSerial(unit.serial), Ink, 16)
            }
        }
    } else if (!closing) Copy(ReportStrings.missingUnit, Muted, 15)
}

@Composable
private fun FieldModel.EarlierDraftReview(review: EarlierRepair) {
    Heading(JobStrings.earlierRepair, 26)
    if (review.sameUnit) ReportUnitLabel()
    Copy(review.message)
    if (review.text.isNotEmpty()) Panel(Mist) { SelectionContainer { Copy(review.text, Ink) } }
    if (review.canMove)
        key(review) {
            Confirm(ReportStrings.useDraft, ReportStrings.moveQuestion) {
                perform {
                    val next = workspace.adoptEarlierRepair(review)
                    open(next, replace = true)
                }
            }
        }
    else if (review.currentDraft)
        Action(ReportStrings.openDraft) { perform { open(review.target, replace = true) } }
    Action(ReportStrings.viewJob, false) { go(Page.JOB, review.source.id) }
    if (review.source == review.target)
        Link(ReportStrings.manageDrafts, Icons.AutoMirrored.Filled.List) { go(Page.DRAFTS) }
}

@Composable
private fun ReportSection(number: String, title: String) {
    Row(
        Modifier.padding(top = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(number, Modifier.clearAndSetSemantics {}, fontFamily = Mono, color = OnSecondary, fontSize = 14.sp)
        Heading(title, 20)
    }
}

@Composable
fun FieldModel.Repair() {
    val id = route.id
    if (route.page == Page.REPAIR && !repairReady) {
        val review = if (record.id == route.id) workspace.earlierRepair(route) else null
        if (review != null) EarlierDraftReview(review)
        else if (busy) Copy(ReportStrings.checkingHistory)
        else Action(ReportStrings.checkVisitAgain) { perform { load() } }
        return
    }
    val edit = route.page == Page.EDIT
    val result = confirmedResult(record, evidence)
    if (route.page == Page.REPORT) {
        val earlier = record.opt("current_for_job") == false
        if (reportDelivered) SyncReceipt()
        Kicker(
            joined(
                if (earlier) ReportStrings.earlierVisit else ReportStrings.confirmed,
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
            Kicker(ReportStrings.work)
            Copy(record.str("action"), Ink, 18, true)
            Copy(serviceResults.toMap()[result].orEmpty(), Blue, 16, true)
            if (check.verification.isNotEmpty())
                Copy(ReportStrings.verified(check.verification), Ink)
            Copy(check.notes)
            Copy(record.strings("fault_codes").joinToString(", "))
            record.rows("parts_used").forEach { Copy(reportPart(it)) }
            record.rows("refrigerant").forEach { Copy(reportGas(it)) }
        }
        val review = ReviewDecision(record)
        androidx.compose.foundation.layout.Column {
            Kicker(ReportStrings.outcome)
            Copy(review.label, Ink, 17, true)
            review.reviewedAt?.let { Copy(ReportStrings.reviewed(format(it, "d MMM yyyy"))) }
            review.teamNote?.let { note ->
                Kicker(ReportStrings.note)
                SelectionContainer { Copy(note, Ink) }
            }
        }
        if (workspace.editLinkIssue(record, route) == null)
            Link(Page.EDIT.title, Icons.Default.Edit) {
                go(Page.EDIT, id, record.str("asset_id"), record.int("version"))
            }
        ReportActions()
        if (record.str("session_id").isNotEmpty()) {
            if (
                results.id == record.str("session_id") &&
                    results.str("job_id") == record.str("job_id")
            ) {
                Link(Page.LOG.title, Icons.AutoMirrored.Filled.List) {
                    go(Page.LOG, record.str("session_id"), record.str("job_id"))
                }
            } else if (workspace.offline) Copy(ReportStrings.reconnectLog)
            else {
                Copy(ReportStrings.missingLog)
                Action(ReportStrings.checkLog, false) { perform { prepareReport() } }
            }
        }
        HistoryLinks()
        return
    }
    if (edit && editProblem.isNotEmpty()) {
        val changed = competingEdit.id.isNotEmpty() || record.int("version") != route.version
        Heading(if (changed) ReportStrings.changedTitle else ReportStrings.reviewEdits)
        Alert(editProblem)
        if (fields.isNotEmpty()) {
            val unsaved = editSummary(fields, evidence)
            SelectionContainer { Copy(unsaved, Ink) }
            ClipboardAction(ReportStrings.copyEdits, unsaved)
        }
        if (competingEdit.id.isNotEmpty()) {
            Panel(Mist) {
                SelectionContainer { Copy(savedReportSummary(competingEdit, evidence), Ink) }
            }
        }
        Action(ReportStrings.viewLatest) { perform { open(reportDestination, replace = true) } }
        if (fields.isNotEmpty())
            Action(DraftStrings.discardEdits, primary = false, danger = true) { showDiscard = true }
        return
    }
    if (
        record.int("version") != route.version ||
            route.context != record.str("asset_id") ||
            route.context.isBlank()
    ) {
        Alert(ReportStrings.recordChanged)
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
        if (issue.editable) Input("symptom", ReportStrings.symptom, issue.hint, lines = 2)
        if (stopped) {
            Alert(ReportStrings.safetyConcern, true)
            Copy(VisitDelivery(results, workspace.queue).safety, Ink, 16, true)
        }
        if (field("_original").isNotEmpty()) Alert(ReportStrings.staleEvidence)
        if (results.flag("missing")) Alert(ReportStrings.missingEvidence)
        if (field("result") != "unverified") RepairPlan()
        val accepted = acceptedCause(results)
        if (
            accepted != null &&
                !stopped &&
                !missingStep(results) &&
                (field("root_cause") != accepted || field("accepted") != "yes")
        ) {
            Confirm(ReportStrings.useCause, ReportStrings.replaceCause) {
                set("root_cause", accepted)
                set("proposal", accepted)
                set("accepted", "yes")
            }
        }
    }
    ReportSection("01", ReportStrings.repairWork)
    Input("root_cause", ReportStrings.cause, ReportStrings.causeHint, 2)
    Input(
        "action",
        ReportStrings.workEntry,
        ReportStrings.workHint,
        3,
        shortLabel = PlanStrings.customerUpdate,
    )
    Copy(ReportStrings.workWarning, size = 15)
    ReportSection("02", ReportStrings.service)
    val source = evidence
    if (source != null) ReadingCheck(source)
    else if (field("after").isNotEmpty())
        ReportGroup("after") {
            Alert(ReportStrings.missingCheck, true)
            Action(ReadingStrings.remove, false) { set("after", "") }
        }
    if (field("_previousVerification").isNotBlank()) {
        Copy(ReportStrings.previous, Ink, 16, true)
        Copy(field("_previousVerification"))
        Copy(ReportStrings.verifyAgain)
    }
    ReportGroup("result") {
        Options(serviceResults, field("result")) { set("result", it) }
        reportWarnings.firstOrNull { it.field == "result" }?.let { Alert(it.message, true) }
    }
    if (field("result") == "restored")
        Input("restored", ReportStrings.verify, ReportStrings.test, 2)
    if (field("result") == "unverified") {
        Input("unverified", ReportStrings.reason, lines = 2)
        if (!edit) {
            Alert(ReportStrings.followUpEnds)
            RepairPlan()
        }
    }
    ReportSection("03", ReportStrings.details)
    RepairDisclosure(RepairSection.CODES) { FaultCodes() }
    Supplies()
    Input("notes", ReportStrings.privateNotes, lines = 3)
    Copy(ReportStrings.privateHint, size = 15)
    if (!edit && repairPrompt.canKeepOpen) Action(ReportStrings.keepJobOpen, false) { back() }
}

// A fixed weight can break one label even when the two buttons fit together.
// Reserve each button's full label and padding before sharing the spare room.
@Composable
private fun ReportButtonLayout(modifier: Modifier, content: @Composable () -> Unit) {
    Layout(content, modifier) { buttons, constraints ->
        val width = constraints.maxWidth
        val gap = 8.dp.roundToPx()
        val primary = buttons.last()
        val cancel = if (buttons.size == 2) buttons.first() else null
        val available = width - gap
        val minimum = cancel?.maxIntrinsicWidth(Constraints.Infinity) ?: 0
        val maximum = if (cancel == null) 0 else available - primary.maxIntrinsicWidth(Constraints.Infinity)
        val paired = cancel != null && minimum <= maximum
        val cancelWidth = if (paired) (available * 0.42f).toInt().coerceIn(minimum, maximum) else width
        val saveWidth = if (paired) available - cancelWidth else width
        val save = primary.measure(constraints.copy(minWidth = saveWidth, maxWidth = saveWidth))
        val back =
            cancel?.measure(
                constraints.copy(minWidth = cancelWidth, maxWidth = cancelWidth, minHeight = save.height)
            )
        val offset = if (back == null || paired) 0 else back.height + gap
        layout(width, offset + save.height) {
            back?.placeRelative(0, 0)
            save.placeRelative(width - saveWidth, offset)
        }
    }
}

// Keep the same confirmation in composition as the IME closes and Cancel returns.
@Composable
fun FieldModel.ReportFooter(typing: Boolean, brief: Boolean, tight: Boolean) {
    val action = reportAction(route, record, repairReady, editProblem, editChanged, actionWait)
    if (action == ReportAction.HIDDEN) return
    val shown = route
    val label = if (action == ReportAction.CLOSE) repairPrompt.label else ReportStrings.saveEdits
    val short =
        if (!brief) null
        else if (action == ReportAction.CLOSE) repairPrompt.shortLabel else ReportStrings.save
    val confirmation =
        if (action == ReportAction.CLOSE) repairPrompt.confirmation
        else ReportStrings.checkBeforeSending
    val showCancel = !typing && action in listOf(ReportAction.SAVE, ReportAction.WAITING)
    HorizontalDivider(color = Border)
    ReportButtonLayout(
        Modifier.widthIn(max = 680.dp)
            .fillMaxWidth()
            .padding(horizontal = if (showCancel) 8.dp else 12.dp, vertical = if (tight) 2.dp else 6.dp),
    ) {
        if (showCancel) {
            Box(propagateMinConstraints = true) {
                Action(CommonStrings.cancel, primary = false, enabled = !busy) { back() }
            }
        }
        Box {
            when {
                action == ReportAction.DONE && !typing ->
                    Action(CommonStrings.done, enabled = !busy) { leaveEditor() }
                action == ReportAction.WAITING -> {
                    val wait = ReportStrings.saveIn(actionWait)
                    // Zero is the widest digit in Geist. Reserve the original digit count
                    // for the whole wait so Cancel cannot move under a finger at 120 → 119.
                    val widest = remember(shown) { wait.replace(Regex("[0-9]"), "0") }
                    Action(
                        wait, enabled = false, shortLabel = if (brief) wait else null,
                        reserveLabel = widest,
                    ) {}
                }
                busy || action == ReportAction.DONE ->
                    Action(label, enabled = false, shortLabel = short) {}
                else ->
                    key(label, confirmation) {
                        val reviewedFields = fields
                        Confirm(
                            label,
                            confirmation,
                            review = repairReview(reviewedFields),
                            shortLabel = short,
                            validate = {
                                route == shown &&
                                    validatedReport(shown.page == Page.EDIT).warnings.isEmpty()
                            },
                        ) {
                            if (
                                route == shown && fields == reviewedFields &&
                                    (action != ReportAction.CLOSE ||
                                        (label == repairPrompt.label &&
                                            confirmation == repairPrompt.confirmation))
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
            throw ServiceError(0, ReportStrings.checkVisit)
        val session = record.obj("session")
        val active = session.str("status") in listOf("active", "concluded")
        val id = route.id
        if (edit) {
            val reason = editProblem
            if (reason.isNotEmpty() || actionWait > 0)
                throw ServiceError(0, reason.ifEmpty { ReportStrings.wait })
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
            throw ServiceError(0, ReportStrings.reviewBeforeSave)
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
            notice = ReportStrings.updated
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
        save(listOf(row), target)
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
            Link(ReportStrings.removeCode(index + 1), danger = true) {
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
        ReportStrings.separatorHint,
        inlineWarning = codes.warning,
        onDone = ::addCodes,
    )
    if (field("pendingCode").isNotEmpty()) {
        Action(
            ReportStrings.addCode,
            false,
            Icons.Default.Add,
            enabled = codes.canAdd,
            onClick = ::addCodes,
        )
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
                    Input("part$i", ReportStrings.number + suffix)
                    Input("desc$i", ReportStrings.description + suffix, NewJobStrings.optional)
                    Input(
                        "qty$i",
                        ReportStrings.quantityTitle + suffix,
                        keyboard = KeyboardType.Decimal,
                    )
                    Link(ReportStrings.removePart + suffix, danger = true) {
                        focus.clearFocus()
                        set("removePart$i", "yes")
                    }
                }
            }
        }
        if (rows.canAddPart) {
            if (suggestions.isNotEmpty()) {
                Panel(Sky) {
                    Kicker(ReportStrings.suggestedParts)
                    Copy(ReportStrings.usedParts)
                    for (item in suggestions) Link(
                        ReportStrings.addItem(
                            joined(item.str("part_number"), item.str("description"))
                        ),
                        Icons.Default.Add,
                    ) {
                        addPart(item)
                    }
                }
            }
            Action(ReportStrings.addPart, false, Icons.Default.Add) { addPart() }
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
                    Input("type$i", UnitStrings.refrigerant + suffix, ReportStrings.example)
                    Input(
                        "charged$i",
                        ReportStrings.chargedLabel + suffix,
                        keyboard = KeyboardType.Decimal,
                    )
                    Input(
                        "recovered$i",
                        ReportStrings.recoveredLabel + suffix,
                        keyboard = KeyboardType.Decimal,
                    )
                    Link(ReportStrings.removeGas + suffix, danger = true) {
                        focus.clearFocus()
                        set("removeGas$i", "yes")
                    }
                }
            }
        }
        if (rows.canAddGas)
            Action(ReportStrings.addGas, false, Icons.Default.Add) {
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
        Link(ReportStrings.openLog, Icons.AutoMirrored.Filled.List, latest.detail) {
            go(Page.LOG, latest.id, latest.job)
        }
    }
    val logs = index.earlier
    if (logs.size == 1) {
        val earlier = logs.single()
        Link(ReportStrings.earlierLog, Icons.AutoMirrored.Filled.List, earlier.detail) {
            go(Page.LOG, earlier.id, earlier.job)
        }
    } else if (logs.size > 1) {
        var expanded by remember(logs) { mutableStateOf(false) }
        Link(
            ReportStrings.earlierLogs(logs.size),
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
            Link(Page.REPORT.title, Icons.Default.CheckCircle, report.label) {
                go(Page.REPORT, report.id, report.job)
            }
        }
    val older = links.earlier
    if (older.size == 1) {
        val report = older.single()
        Link(ReportStrings.earlierReport, Icons.AutoMirrored.Filled.List, report.label) {
            go(Page.REPORT, report.id, report.job)
        }
    } else if (older.size > 1) {
        var expanded by remember(route) { mutableStateOf(false) }
        Link(
            ReportStrings.earlierReports(older.size),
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
    if (links.needsConnection) Copy(ReportStrings.reconnectHistory)
}

@Composable
private fun FieldModel.RepairPlan() {
    if (!record.flag("pending") && assignedWork(record, user.id)) {
        Link(ReportStrings.followUp, Icons.Default.DateRange) {
            go(Page.PLAN, route.id, route.context, route.version)
        }
    }
}

@Composable
private fun SyncReceipt() {
    val size = remember { Animatable(0.75f) }
    LaunchedEffect(Unit) { size.animateTo(1f, tween(180)) }
    Row(
        Modifier.fillMaxWidth().background(Sky, rounded).padding(14.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        horizontalArrangement = Arrangement.spacedBy(9.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Default.CheckCircle, null, Modifier.scale(size.value), tint = OnSecondary)
        Copy(ReportStrings.delivered, OnSecondary, 17, true)
    }
}
