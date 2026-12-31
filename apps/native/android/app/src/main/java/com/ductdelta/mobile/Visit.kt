package com.ductdelta.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private fun FieldModel.displayUnit(unit: String) = specs[unit]?.label ?: unit

private fun FieldModel.addMedia(bytes: ByteArray, kind: String, details: Record) = perform {
    workspace.attach(route.id, bytes, kind, details, route.draft, fields)
    clearForm()
    finishSave(listOf(workspace.queue.last()), route)
}

@Composable
private fun FieldModel.UnsentAnswers(current: Int?, active: Boolean) {
    val kept =
        fields.keys.filter {
            it.startsWith("answer-") && field(it).isNotBlank() && it != "answer-$current"
        }
    for (name in kept.sorted()) Panel(Sky) {
        Kicker(VisitStrings.earlierAnswer)
        SelectionContainer { Copy(field(name), Ink) }
        Copy(VisitStrings.unsentAnswer)
        if (active)
            Action(VisitStrings.saveAsNote, false) {
                submit(event(route.id, "note", obj("text" to field(name))).put("input", name))
            }
        Link(VisitStrings.dismissAnswer, danger = true) { set(name, "") }
    }
}

@Composable
internal fun VisitSymptom(text: String, inLog: Boolean) {
    var expanded by remember(text) { mutableStateOf(false) }
    val preview = remember(text) { visitSymptomPreview(text) }
    if (!inLog && !expanded && (text != preview || text.length > 48)) {
        Row(
            Modifier.fillMaxWidth()
                .clickable(role = Role.Button, onClickLabel = VisitStrings.showFull) {
                    expanded = true
                }
                .heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                preview,
                Modifier.weight(1f),
                color = Muted,
                fontFamily = Face,
                fontSize = 15.sp,
                lineHeight = 21.sp,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Icon(Icons.Default.KeyboardArrowDown, null, tint = OnSecondary)
        }
    } else {
        SelectionContainer {
            Copy(if (expanded) text else preview, if (inLog) Ink else Muted, if (inLog) 16 else 15)
        }
        if (expanded || text != preview)
            Action(if (expanded) VisitStrings.showLess else VisitStrings.showFull, false) {
                expanded = !expanded
            }
    }
}

@Composable
private fun FieldModel.CompareReading(review: EarlierReading) {
    Kicker(VisitStrings.answered(review.step))
    Heading(review.title)
    Panel {
        Kicker(VisitStrings.localDraft)
        Copy(review.value + " " + displayUnit(review.unit), Ink, 24, true)
        HorizontalDivider()
        Kicker(VisitStrings.recorded)
        Copy((review.recorded + " " + displayUnit(review.recordedUnit)).trim(), Ink, 24, true)
    }
    Copy(VisitStrings.discardInfo)
    Action(NewJobStrings.keep) { back() }
    Link(VisitStrings.view, Icons.AutoMirrored.Filled.List) {
        go(Page.VISIT, route.id, route.context)
    }
    key(review) {
        Confirm(DraftStrings.discard, VisitStrings.confirmDiscard, true) {
            perform {
                if (!flush()) return@perform
                workspace.discardEarlierReading(review, route, currentWork, record)
                clearForm()
                open(Route(Page.VISIT, route.id, route.context), replace = true)
            }
        }
    }
}

@Composable
internal fun FieldModel.Visit(meter: MeterLayout?, inlineSync: MeterStatus?) {
    val readOnly = route.page in listOf(Page.EVIDENCE, Page.LOG)
    val view = workspace.displayVisit(record, readOnly = readOnly)
    val card = currentCard(view)
    val events = view.rows("events")
    val status = view.str("status")
    val id = route.id
    val unit = currentWork.obj("asset")
    val active =
        !readOnly &&
            unit.id == currentWork.str("asset_id") &&
            visitWritable(currentWork, view, user.id, workspace.queue)
    val stopped = events.any(::safetyStop)
    val delivery = VisitDelivery(view, workspace.queue)
    val confirmed = acceptedCause(view)
    val matches = view.id == id && view.str("job_id") == route.context
    if (
        route.page == Page.READING &&
            meter != null &&
            matches &&
            active &&
            !stopped &&
            card != null &&
            card.str("kind") == "test" &&
            card.int("seq") == route.version
    ) {
        Reading(card, meter, inlineSync)
        return
    }
    // A step can change while the meter is open. Keep Sync available on its replacement.
    if (inlineSync != null) MeterSync(inlineSync)
    if (!matches) {
        Alert(VisitStrings.wrongJob, true)
        if (route.page == Page.READING) Action(CorrectionStrings.back) { back() }
        return
    }
    if (route.page == Page.READING) {
        if (stopped) {
            Alert(VisitStrings.safetyStop, true)
            Copy(delivery.safety, Ink, 16, true)
            Link(VisitStrings.view, Icons.AutoMirrored.Filled.List) {
                go(Page.VISIT, route.id, route.context)
            }
        } else {
            val review = workspace.earlierReading(route, currentWork, record)
            if (review != null) CompareReading(review)
            else {
                Alert(VisitStrings.checkChanged)
                Action(VisitStrings.update) { perform { load() } }
                Link(VisitStrings.view, Icons.AutoMirrored.Filled.List) {
                    go(Page.VISIT, route.id, route.context)
                }
            }
        }
        return
    }
    val symptom =
        events.firstOrNull { it.str("kind") == "symptom" }?.obj("payload")?.str("text").orEmpty()
    val missing = !stopped && missingStep(view)
    if (active) {
        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
            val identity = visitUnit(unit)
            Text(
                identity.title,
                Modifier.semantics { heading() },
                color = Ink,
                fontFamily = Face,
                fontSize = 20.sp,
                lineHeight = 25.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (identity.caption.isNotEmpty())
                Copy(
                    identity.caption,
                    Ink,
                    15,
                    true,
                    Modifier.clearAndSetSemantics { contentDescription = identity.spoken },
                )
            if (symptom.isNotBlank()) VisitSymptom(symptom, false)
        }
    } else {
        if (symptom.isNotBlank()) VisitSymptom(symptom, false)
        Kicker(visitRecordLabel(status, evidence = route.page == Page.EVIDENCE))
        val identity = LogEquipment(view, currentWork, user.id)
        Copy(identity.label)
        if (identity.changed) {
            Alert(VisitStrings.unitChanged)
        }
    }
    val canCorrect =
        active &&
            !missing &&
            workspace.queue.none { it.str("resource_id") == id && it.has("error") }
    val latest =
        if (canCorrect) latestResult(events)?.takeIf { it.unit.isEmpty() || specs[it.unit] != null }
        else null
    val correcting = canCorrect && editingResult != null
    if (stopped) {
        Alert(VisitStrings.safetyStop, true)
        Copy(delivery.safety, Ink, 16, true)
    } else if (active && !correcting && !missing) card?.strings("safety")?.forEach { Alert(it) }
    if (!correcting && latest != null) LastResult(latest)
    if (correcting) Correction(latest)
    else if (!stopped) {
        if (active && missing) {
            Alert(VisitStrings.missingStep)
            Action(VisitStrings.update) { perform { load() } }
        } else if (active && card != null) key(card.int("seq")) { Step(card) }
        else if (active && confirmed != null)
            Panel(Sky) {
                Kicker(VisitStrings.causeConfirmed)
                Heading(confirmed, 21)
                Copy(VisitStrings.recordWork)
            }
        else if (active && awaitingCheck(view)) VisitProgress(id, route.context)
        else if (active && events.any { it.flag("pending") || it.str("kind") == "pending" })
            Alert(VisitStrings.waitingSync)
        else if (active) {
            Alert(VisitStrings.paused)
            if (events.lastOrNull()?.str("kind") == "error")
                Action(VisitStrings.tryAgain, false) { submit(event(route.id, "resumed", obj())) }
        }
    }
    val proposal = if (active && !correcting) proposalFeedback(view) else null
    proposal?.let { key(it.seq) { FlagProposal(it) } }
    if (!readOnly && !correcting) {
        UnsentAnswers(card?.int("seq"), active)
        UnsentReasons(if (active) card else null, proposal)
    }
    if (active && !correcting) {
        Link(Page.HELP.title, Icons.Default.Email) { go(Page.HELP, id) }
        visitTarget?.let { target ->
            Link(ReportStrings.followUp, Icons.Default.DateRange) {
                visitDestination(Page.PLAN, target)
            }
            Link(workspace.repairLinks(currentWork).title, Icons.Default.Build) {
                visitDestination(Page.REPAIR, target)
            }
            Heading(VisitStrings.notes, 21)
            Input("note", VisitStrings.observation, VisitStrings.noteHint, 2)
            val note = VisitText(field("note"))
            if (note.problem.isNotEmpty()) Alert(note.problem, true)
            Action(VisitStrings.saveNote, false, enabled = note.enabled) { saveNote(target) }
        }
        Photo(PhotoPurpose.VisitNote)
        if (card?.str("kind") !in listOf("ask", "inspect"))
            key(card?.int("seq")) {
                Voice(VoicePurpose.NOTE) { bytes, duration ->
                    addMedia(bytes, "audio", obj("duration_ms" to duration))
                }
            }
    }
    if (active && !correcting) UnsentCorrections(latest?.field)
    var gallery by remember { mutableStateOf<PhotoGallery?>(null) }
    gallery?.let { EvidenceViewer(it) { gallery = null } }
    if (route.page != Page.LOG) Heading(Page.LOG.title, 21)
    var limit by remember(route) { mutableIntStateOf(VisitLog.BATCH_SIZE) }
    val log = VisitLog(events, limit)
    for (index in log.indices) key(index) {
        val row = events[index]
        val kind = row.str("kind")
        val entry = VisitLogEntry(row, specs)
        val text = entry.text
        Panel {
            Kicker(joined(entry.title, delivery.status(row) ?: format(row.str("created_at"))))
            if (kind == "audio") {
                val words = log.transcripts[row.int("seq")].orEmpty()
                SelectionContainer {
                    Copy(
                        words.ifEmpty {
                            if (active) VisitStrings.awaitingTranscript
                            else VisitStrings.transcriptFailed
                        },
                        Ink,
                    )
                }
            } else if (kind == "step_card") {
                val trusted = reviewedCard(row)
                Copy(
                    if (stopped || missing || trusted == null) VisitStrings.withheld
                    else trusted.str("title"),
                    Ink,
                    16,
                    true,
                )
            } else if (kind == "symptom" && text.isNotBlank()) VisitSymptom(text, true)
            else if (text.isNotBlank()) SelectionContainer { Copy(text, Ink) }
            if (entry.note.isNotBlank()) SelectionContainer { Copy(entry.note, Ink) }
            for (number in 1..photoCount(row)) {
                val group = photoGallery(id, events, row, number, workspace.queue) ?: continue
                Link(VisitStrings.viewGroup(group.label.lowercase()), Icons.Default.Search) {
                    gallery = group
                }
            }
        }
    }
    if (log.remaining > 0)
        Action(VisitStrings.earlierEntries(log.remaining), false) { limit += VisitLog.BATCH_SIZE }
    if (active && !correcting)
        visitTarget?.let { target ->
            Heading(VisitStrings.end, 20)
            Options(endReasons, field("end")) { set("end", it) }
            if (field("end").isNotEmpty()) {
                val review = visitEnding(target, fields, workspace.drafts)
                if (review.reason == "escalated") Copy(EndVisitStrings.escalationHint)
                Input("endNote", EndVisitStrings.note, NewJobStrings.optional, lines = 2)
                if (review.problem.isNotEmpty()) Alert(review.problem, true)
                else key(review) { Confirm(review.label, review.detail, true) { endVisit(review) } }
            }
        }
}

@Composable
private fun FieldModel.FlagProposal(target: ProposalFeedback) {
    var expanded by remember(target) { mutableStateOf(false) }
    Link(VisitStrings.reportProblem, Icons.Default.Warning, expanded = expanded) {
        expanded = !expanded
    }
    if (expanded) {
        Copy(VisitStrings.reasonHint)
        val reason = field(target.reason)
        Options(ProposalFeedback.reasons.map { it to VisitStrings.reason(it) }, reason) {
            set(target.reason, it)
        }
        Input(target.note, VisitStrings.optionalDetails, VisitStrings.detailsHint, lines = 2)
        val unsafe = reason == "unsafe_suggestion"
        if (unsafe) Alert(VisitStrings.stopDetail, true)
        Action(
            if (unsafe) VisitStrings.stopAndReport else VisitStrings.sendFeedback,
            false,
            danger = unsafe,
            enabled = reason in ProposalFeedback.reasons,
        ) {
            sendProposalFeedback(target)
        }
    }
}

// The choice of task is separate from the reason. Keep both tasks the same
// width, switching to full rows when the labels need more room.
@Composable
private fun StepActions(current: StepAction, select: (StepAction) -> Unit) {
    BoxWithConstraints(
        Modifier.fillMaxWidth().background(Sunken, rounded).padding(4.dp).selectableGroup()
    ) {
        if (maxWidth >= 316.dp * LocalDensity.current.fontScale) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                for (choice in StepAction.entries) {
                    StepOption(choice, current, Modifier.weight(1f), select)
                }
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                for (choice in StepAction.entries) {
                    StepOption(choice, current, Modifier.fillMaxWidth(), select)
                }
            }
        }
    }
}

@Composable
private fun StepOption(
    choice: StepAction,
    current: StepAction,
    modifier: Modifier = Modifier,
    select: (StepAction) -> Unit,
) {
    val active = choice == current
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier
            .clip(shape)
            .then(if (active) Modifier.background(White).border(1.5.dp, Blue, shape) else Modifier)
            .selectable(selected = active, role = Role.RadioButton) { select(choice) }
            .heightIn(min = 48.dp)
            .padding(horizontal = 6.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally),
    ) {
        if (active) Icon(Icons.Default.Check, null, Modifier.size(18.dp), tint = OnSecondary)
        Copy(choice.label, if (active) OnSecondary else Ink, 15, true, textAlign = TextAlign.Center)
    }
}

@Composable
private fun FieldModel.StepConcern(seq: Int) {
    val draft = StepDraft(seq)
    var selected by remember(seq) { mutableStateOf<StepAction?>(null) }
    val keyboard = LocalSoftwareKeyboardController.current
    val focus = LocalFocusManager.current
    Link(VisitStrings.skipOrReport, Icons.Default.Warning, expanded = selected != null) {
        keyboard?.hide()
        focus.clearFocus()
        selected = if (selected == null) draft.firstAction(fields) else null
    }
    val mode = selected ?: return
    val generation = workspace.epoch
    val report = draft.report(mode.kind, workspace.displayVisit(record), fields)
    val key = mode.field(draft)
    val unsafe = report?.stopsChecks == true
    StepActions(mode) { selected = it }
    Heading(mode.question, 19)
    Options(mode.reasons.map { it to VisitStrings.reason(it) }, field(key)) { set(key, it) }
    Input(draft.details, VisitStrings.optionalDetails, VisitStrings.detailsHint, lines = 2)
    if (unsafe) Alert(VisitStrings.stopDetail, true)
    Action(mode.button(report), false, danger = unsafe, enabled = report != null) {
        if (report != null) sendStepReport(report, generation)
    }
}

@Composable
private fun QuickAnswers(choices: List<String>, submit: (String) -> Unit) {
    if (choices.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Copy(VisitStrings.quickAnswer, Ink, 15, true)
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val density = LocalDensity.current
            val measure = rememberTextMeasurer()
            val style = TextStyle(fontFamily = Face, fontWeight = FontWeight.SemiBold, fontSize = 17.sp)
            // Each half reserves the same horizontal insets as Action.
            val room = with(density) { ((maxWidth - 12.dp) / 2 - 28.dp).roundToPx() }
            if (
                choices.size == 2 && density.fontScale < 1.3f &&
                    choices.all {
                        val text = measure.measure(it, style)
                        text.lineCount == 1 && text.size.width <= room
                    }
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    for (choice in choices) Box(Modifier.weight(1f)) {
                        Action(choice, false) { submit(choice) }
                    }
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    for (choice in choices) Action(choice, false) { submit(choice) }
                }
            }
        }
    }
}

@Composable
private fun FieldModel.Step(card: Record) {
    val id = route.id
    val seq = card.int("seq")
    val kind = card.str("kind")
    val expected = card.obj("expected")
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Kicker(VisitStrings.stepTitle(card.int("step"), VisitStrings.stepKind(kind)))
        Heading(card.str("title"), 28)
        Copy(card.str("instruction"), Ink, 18)
        val unit = preferredUnit(expected.str("unit"), company.str("unit_system"))
        meterScale(expected, unit, null)?.let { scale ->
            ExpectedReading(scale, displayUnit(unit))
        }
    }
    if (kind == "conclude") {
        val proposal = card.obj("conclusion")
        Panel(Navy) {
            Kicker(VisitStrings.proposal, Mint)
            Heading(proposal.str("cause"), 22, White)
            Copy(proposal.str("action"), White)
            for (part in proposal.rows("parts")) Copy(
                joined(part.str("part_number"), part.str("description")),
                Sky,
            )
        }
        Confirm(VisitStrings.accept, VisitStrings.confirmFinding) { decide(seq, true) }
        val rejection = StepDraft(seq).rejection
        Input(rejection, VisitStrings.explain, lines = 2)
        Action(VisitStrings.reject, false, enabled = field(rejection).isNotBlank()) {
            decide(seq, false)
        }
    } else {
        if (kind == "test")
            Action(VisitStrings.reading) { go(Page.READING, id, route.context, seq) }
        val entry = StepEntry(route, workspace.epoch, record, seq)
        val choices = card.strings("choices")
        QuickAnswers(choices) { submitStep(entry, StepEntry.Choice(it)) }
        StepConcern(seq)
        if (kind != "test") {
            val name = "answer-$seq"
            val waiting = waitingForSpeech(workspace.displayVisit(record), seq)
            if (waiting) Alert(VisitStrings.voiceSaved)
            val label = if (waiting || choices.isNotEmpty()) VisitStrings.type else VisitStrings.answer
            Input(name, label, lines = 2)
            val answer = VisitText(field(name))
            if (answer.problem.isNotEmpty()) Alert(answer.problem, true)
            Action(VisitStrings.submit, enabled = answer.enabled) {
                submitStep(entry, StepEntry.Text(answer.text))
            }
            if (!waiting)
                key(seq) {
                    Voice(VoicePurpose.ANSWER) { bytes, duration ->
                        addMedia(
                            bytes,
                            "audio",
                            obj("for_card_seq" to seq, "duration_ms" to duration),
                        )
                    }
                }
            if (kind == "inspect") {
                Copy(MediaStrings.answer, Ink, 16, true)
                key(seq) { Photo(PhotoPurpose.Inspect(seq)) }
            }
        }
    }
    for (ref in card.rows("citations")) Link(
        ref.str("label").ifBlank { VisitStrings.reference },
        Icons.Default.Info,
        ref.str("claim"),
    ) {
        go(if (ref.str("source") == "page") Page.DOCUMENT else Page.REPORT, ref.id)
    }
    var show by remember(seq) { mutableStateOf(false) }
    if (card.rows("hypotheses").isNotEmpty())
        Link(VisitStrings.causes, Icons.AutoMirrored.Filled.List, expanded = show) { show = !show }
    if (show) card.rows("hypotheses").forEach { Copy(it.str("cause")) }
}

@Composable
private fun FieldModel.UnsentReasons(card: Record?, proposal: ProposalFeedback?) {
    for (draft in unsentStepFields(fields, card, proposal)) key(draft.seq) {
        Panel(Sky) {
            Kicker(if (draft.seq == 0) VisitStrings.unknownDetails else VisitStrings.earlierDetails)
            SelectionContainer { Copy(draft.text, Ink) }
            Link(VisitStrings.dismissDetails, danger = true) { draft.names.forEach { set(it, "") } }
        }
    }
}

@Composable
private fun FieldModel.LastResult(latest: VisitCorrection) {
    val result =
        if (latest.unit.isEmpty()) CorrectionStrings.lastAnswer(singleLine(latest.text))
        else CorrectionStrings.lastReading(latest.text, displayUnit(latest.unit))
    Row(
        Modifier.fillMaxWidth()
            .clip(rounded)
            .background(Mist)
            .clickable(role = Role.Button) {
                editingResult = latest
                focusRequest = latest.field
            }
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(Icons.Default.Edit, null, tint = OnSecondary)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(
                result,
                color = Ink,
                fontFamily = Face,
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold,
                lineHeight = 22.sp,
                maxLines = if (latest.unit.isEmpty()) 3 else Int.MAX_VALUE,
                overflow = TextOverflow.Ellipsis,
            )
            Copy(CorrectionStrings.correct, OnSecondary, 15, true)
        }
    }
}

@Composable
private fun FieldModel.Correction(latest: VisitCorrection?) {
    val edit = editingResult
    if (edit != null) {
        Heading(CorrectionStrings.correct, 21)
        if (latest != null) {
            Kicker(CorrectionStrings.saved)
            SelectionContainer {
                Copy(
                    listOf(latest.text, displayUnit(latest.unit))
                        .filter { it.isNotBlank() }
                        .joinToString(" "),
                    Ink,
                )
            }
        }
        val selected = edit.selectedUnit(fields)
        if (latest?.matches(edit) != true) {
            Alert(CorrectionStrings.changed)
            Kicker(CorrectionStrings.edit)
            val draft =
                listOf(field(edit.field), displayUnit(selected))
                    .filter { it.isNotBlank() }
                    .joinToString(" ")
            SelectionContainer { Copy(draft.ifBlank { CorrectionStrings.noChanges }, Ink) }
        } else {
            if (edit.value != null) {
                val units = edit.units(specs)
                if (units.size > 1 || selected !in units) {
                    Options(units.map { it to displayUnit(it) }, selected) { choice ->
                        if (edit.field !in fields) set(edit.field, edit.text)
                        set(edit.unitField, choice)
                    }
                }
                Input(edit.field, CorrectionStrings.reading(displayUnit(selected)))
                val entered = field(edit.field)
                val spec = specs[selected]
                if (selected !in units || spec == null) Alert(CorrectionStrings.checkValue, true)
                else if (entered.isNotEmpty() && spec.parse(entered) == null)
                    Alert(spec.invalidEntry(entered).explanation, true)
            } else Input(edit.field, CorrectionStrings.answer, lines = 3)
            val shown = edit.entry(fields, specs)
            if (shown != null && shown.unusual)
                key(shown) {
                    Confirm(
                        CorrectionStrings.unusual,
                        CorrectionStrings.confirm(shown.text, displayUnit(shown.unit)),
                    ) {
                        saveCorrection(edit, shown, confirmed = true)
                    }
                }
            else
                Action(CorrectionStrings.save, false, enabled = shown != null) {
                    if (shown != null) saveCorrection(edit, shown)
                }
        }
        Link(CorrectionStrings.back) { closeCorrection() }
    }
}

@Composable
private fun FieldModel.UnsentCorrections(current: String?) {
    val names = fields.keys.map { it.removePrefix("unit-") }.toSet()
    val earlier =
        names.filter {
            (it == "correct" || it.startsWith("correct-")) &&
                it != current &&
                (field(it).isNotBlank() || field("unit-$it").isNotBlank())
        }
    for (name in earlier.sorted()) Panel(Sky) {
        Kicker(CorrectionStrings.earlier)
        val draft =
            listOf(field(name), displayUnit(field("unit-$name")))
                .filter { it.isNotBlank() }
                .joinToString(" ")
        SelectionContainer { Copy(draft, Ink) }
        Link(CorrectionStrings.dismiss, danger = true) {
            set(name, "")
            set("unit-$name", "")
        }
    }
}
