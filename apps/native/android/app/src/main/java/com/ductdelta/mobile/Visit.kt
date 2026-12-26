package com.ductdelta.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private fun FieldModel.displayUnit(unit: String) = specs[unit]?.label ?: unit

private fun Record.decimal(key: String) =
    (opt(key) as? Number)?.toString()?.removeSuffix(".0").orEmpty()

private fun FieldModel.observation(kind: String, payload: Record) =
    submit(event(route.id, kind, payload), Route(Page.VISIT, route.id, route.context))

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
        Kicker("Unsent answer · Earlier step")
        SelectionContainer { Copy(field(name), Ink) }
        Copy("The step changed. Your text has not been sent.")
        if (active)
            Action("Save as visit note", false) {
                submit(event(route.id, "note", obj("text" to field(name))).put("input", name))
            }
        Link("Dismiss unsent answer", danger = true) { set(name, "") }
    }
}

@Composable
internal fun VisitSymptom(text: String, inLog: Boolean) {
    var expanded by remember(text) { mutableStateOf(false) }
    val preview = remember(text) { visitSymptomPreview(text) }
    if (!inLog && !expanded && (text != preview || text.length > 48)) {
        Row(
            Modifier.fillMaxWidth()
                .clickable(role = Role.Button, onClickLabel = "Show full symptom") {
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
            Action(if (expanded) "Show less" else "Show full symptom", false) {
                expanded = !expanded
            }
    }
}

@Composable
private fun FieldModel.CompareReading(review: EarlierReading) {
    Kicker("Step " + review.step + " · Already answered")
    Heading(review.title)
    Panel {
        Kicker("Draft on this phone")
        Copy(review.value + " " + displayUnit(review.unit), Ink, 24, true)
        HorizontalDivider()
        Kicker("Recorded on the visit")
        Copy((review.recorded + " " + displayUnit(review.recordedUnit)).trim(), Ink, 24, true)
    }
    Copy("Your draft hasn’t been sent. Discarding it leaves the recorded response unchanged.")
    Action("Keep draft") { back() }
    Link("View visit", Icons.AutoMirrored.Filled.List) { go(Page.VISIT, route.id, route.context) }
    key(review) {
        Confirm(
            "Discard draft",
            "Remove this reading from this phone? The recorded response stays on the visit.",
            true,
        ) {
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
fun FieldModel.Visit() {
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
    val confirmed = acceptedCause(view)
    if (view.id != id || view.str("job_id") != route.context) {
        Alert("This visit doesn’t match the job. Return to the work order.", true)
        if (route.page == Page.READING) Action("Back to visit") { back() }
        return
    }
    if (route.page == Page.READING) {
        if (
            active &&
                !stopped &&
                card != null &&
                card.str("kind") == "test" &&
                card.int("seq") == route.version
        ) {
            Reading(card)
        } else {
            val review = workspace.earlierReading(route, currentWork, record)
            if (review != null) CompareReading(review)
            else {
                Alert("The check changed. Update the visit to check for a recorded response.")
                Action("Update visit") { perform { load() } }
                Link("View visit", Icons.AutoMirrored.Filled.List) {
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
        Kicker(
            if (route.page == Page.EVIDENCE) "Latest synced evidence · Read only"
            else "Visit log · Read only"
        )
        val identity = LogEquipment(view, currentWork, user.id)
        Copy(identity.label)
        if (identity.changed) {
            Alert("The equipment on this job has changed since diagnosis.")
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
    if (stopped)
        Alert("Safety concern reported. Do not perform this check. Consult your lead.", true)
    else if (active && !correcting && !missing) card?.strings("safety")?.forEach { Alert(it) }
    if (!correcting && latest != null) LastResult(latest)
    if (correcting) Correction(latest)
    else if (!stopped) {
        if (active && missing) {
            Alert("A newer check is missing. Update this visit before following instructions.")
            Action("Update visit") { perform { load() } }
        } else if (active && card != null) key(card.int("seq")) { Step(card) }
        else if (active && confirmed != null)
            Panel(Sky) {
                Kicker("Cause confirmed")
                Heading(confirmed, 21)
                Copy("Record the work you completed and how you checked the result.")
            }
        else if (active && awaitingCheck(view)) VisitProgress(id, route.context)
        else if (active && events.any { it.flag("pending") || it.str("kind") == "pending" })
            Alert("Waiting to sync this visit.")
        else if (active) {
            Alert(
                "Guidance paused. There’s no verified next check. Consult your lead or record your own findings."
            )
            if (events.lastOrNull()?.str("kind") == "error")
                Action("Try guidance again", false) { observation("resumed", obj()) }
        } else Kicker(status.words())
    }
    val proposal = if (active && !correcting) proposalFeedback(view) else null
    proposal?.let { key(it.seq) { FlagProposal(it) } }
    if (!readOnly && !correcting) {
        UnsentAnswers(card?.int("seq"), active)
        UnsentReasons(if (active) card else null, proposal)
    }
    if (active && !correcting) {
        Link("Ask a lead", Icons.Default.Email) { go(Page.HELP, id) }
        visitTarget?.let { target ->
            Link("Plan a follow-up", Icons.Default.DateRange) {
                visitDestination(Page.PLAN, target)
            }
            Link(workspace.repairLinks(currentWork).title, Icons.Default.Build) {
                visitDestination(Page.REPAIR, target)
            }
            Heading("Visit notes", 21)
            Input("note", "Observation", "Add a private visit note", 2)
            val note = VisitText(field("note"))
            if (note.problem.isNotEmpty()) Alert(note.problem, true)
            Action("Save note", false, enabled = note.enabled) { saveNote(target) }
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
    Heading("Visit log", 21)
    var limit by remember(route) { mutableIntStateOf(VisitLog.BATCH_SIZE) }
    val log = VisitLog(events, limit)
    for (index in log.indices) key(index) {
        val row = events[index]
        val p = row.obj("payload")
        val kind = row.str("kind")
        val content = if (kind == "correction") p.obj("replacement") else p
        val q = content.obj("quantity")
        val text =
            joined(
                content.str("text"),
                content.str("choice"),
                content.str("caption"),
                if (kind == "abandoned") endReason(content.str("reason"))
                else content.str("reason").words(),
                if (q.length() > 0) "${q.decimal("value")} ${displayUnit(q.str("unit"))}" else "",
            )
        Panel {
            val title =
                if (kind == "audio") voiceTitle(p)
                else if (kind == "abandoned") "Diagnosis ended" else kind.words()
            Kicker(
                joined(
                    title,
                    if (row.flag("pending")) "Waiting to sync" else format(row.str("created_at")),
                )
            )
            if (kind == "audio") {
                val words = log.transcripts[row.int("seq")].orEmpty()
                SelectionContainer {
                    Copy(
                        words.ifEmpty {
                            if (active) "Waiting for transcription." else "Transcript unavailable."
                        },
                        Ink,
                    )
                }
            } else if (kind == "step_card") {
                val trusted = reviewedCard(row)
                Copy(
                    if (stopped || missing || trusted == null) "Guidance withheld"
                    else trusted.str("title"),
                    Ink,
                    16,
                    true,
                )
            } else if (kind == "symptom" && text.isNotBlank()) VisitSymptom(text, true)
            else if (text.isNotBlank()) SelectionContainer { Copy(text, Ink) }
            if (kind in listOf("feedback", "abandoned") && p.str("note").isNotBlank())
                SelectionContainer { Copy(p.str("note"), Ink) }
            for (number in 1..photoCount(row)) {
                val group = photoGallery(id, events, row, number, workspace.queue) ?: continue
                Link("View " + group.label.lowercase(), Icons.Default.Search) { gallery = group }
            }
        }
    }
    if (log.remaining > 0)
        Action("Show earlier entries (${log.remaining} remaining)", false) {
            limit += VisitLog.BATCH_SIZE
        }
    if (active && !correcting)
        visitTarget?.let { target ->
            Heading("End diagnosis", 20)
            Options(endReasons, field("end")) { set("end", it) }
            if (field("end").isNotEmpty()) {
                val review = visitEnding(target, fields, workspace.drafts)
                if (review.reason == "escalated")
                    Copy("This records the contact. It won’t send a lead request.")
                Input("endNote", "End note", "Optional", lines = 2)
                if (review.problem.isNotEmpty()) Alert(review.problem, true)
                else key(review) { Confirm(review.label, review.detail, true) { endVisit(review) } }
            }
        }
}

@Composable
private fun FieldModel.FlagProposal(target: ProposalFeedback) {
    var expanded by remember(target) { mutableStateOf(false) }
    Link("Report a problem or safety risk", Icons.Default.Warning) { expanded = !expanded }
    if (expanded) {
        Copy("Choose a reason. An unsafe suggestion stops guided checks for this visit.")
        val reason = field(target.reason)
        Options(ProposalFeedback.reasons.map { it to it.words() }, reason) {
            set(target.reason, it)
        }
        Input(target.note, "Details (optional)", "Up to 1,000 characters", lines = 2)
        val unsafe = reason == "unsafe_suggestion"
        Action(
            if (unsafe) "Stop and report safety concern" else "Send feedback",
            false,
            danger = unsafe,
            enabled = reason in ProposalFeedback.reasons,
        ) {
            sendProposalFeedback(target)
        }
    }
}

@Composable
private fun FieldModel.Step(card: Record) {
    val id = route.id
    val seq = card.int("seq")
    val kind = card.str("kind")
    val expected = card.obj("expected")
    Kicker("Step ${card.int("step")}  /  ${kind.words()}")
    Heading(card.str("title"), 28)
    Copy(card.str("instruction"), Ink, 18)
    if (expected.has("value"))
        Panel(Sky) {
            Kicker("Expected")
            val unit = preferredUnit(expected.str("unit"), company.str("unit_system"))
            meterScale(expected, unit, null)?.let { Heading(it.expected(displayUnit(unit))) }
        }
    if (kind == "conclude") {
        val proposal = card.obj("conclusion")
        Panel(Navy) {
            Kicker("Proposed cause", Mint)
            Heading(proposal.str("cause"), 22, White)
            Copy(proposal.str("action"), White)
            for (part in proposal.rows("parts")) Copy(
                joined(part.str("part_number"), part.str("description")),
                Sky,
            )
        }
        Confirm(
            "Accept cause",
            "Confirm your finding. Work performed and service checks must be entered separately.",
        ) {
            decide(seq, true)
        }
        val rejection = StepDraft(seq).rejection
        Input(rejection, "If you disagree, explain why", lines = 2)
        Action("Reject and continue", false, enabled = field(rejection).isNotBlank()) {
            decide(seq, false)
        }
    } else {
        if (kind == "test") Action("Enter reading") { go(Page.READING, id, route.context, seq) }
        for (choice in card.strings("choices")) Action(choice, false) {
            observation("answer", obj("for_card_seq" to seq, "choice" to choice))
        }
        if (kind != "test") {
            val name = "answer-$seq"
            val waiting = waitingForSpeech(workspace.displayVisit(record), seq)
            if (waiting)
                Alert("Voice answer saved. You can type instead while transcription is pending.")
            Input(name, if (waiting) "Type answer" else "Your answer", lines = 2)
            val answer = VisitText(field(name))
            if (answer.problem.isNotEmpty()) Alert(answer.problem, true)
            Action("Submit answer", enabled = answer.enabled) {
                observation("answer", obj("for_card_seq" to seq, "text" to field(name)))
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
                Copy("Photo answer", Ink, 16, true)
                key(seq) { Photo(PhotoPurpose.Inspect(seq)) }
            }
        }
        var skipping by remember(seq) { mutableStateOf(false) }
        Link("Skip or report a concern", Icons.Default.Warning) { skipping = !skipping }
        if (skipping) {
            val draft = StepDraft(seq)
            val visit = workspace.displayVisit(record)
            val generation = workspace.epoch
            val skipped = draft.report("skip", visit, fields)
            val feedback = draft.report("feedback", visit, fields)
            Options(StepDraft.skips.map { it to it.words() }, field(draft.skip)) {
                set(draft.skip, it)
            }
            Input(draft.details, "Details (optional)", "Up to 1,000 characters")
            val risk = skipped?.reason == "unsafe"
            Action(
                if (risk) "Stop and skip unsafe check" else "Skip check",
                false,
                danger = risk,
                enabled = skipped != null,
            ) {
                if (skipped != null) sendStepReport(skipped, generation)
            }
            Options(StepDraft.reasons.map { it to it.words() }, field(draft.feedback)) {
                set(draft.feedback, it)
            }
            val unsafe = feedback?.reason == "unsafe_suggestion"
            Action(
                if (unsafe) "Stop and report safety concern" else "Request another check",
                false,
                danger = unsafe,
                enabled = feedback != null,
            ) {
                if (feedback != null) sendStepReport(feedback, generation)
            }
        }
    }
    for (ref in card.rows("citations")) Link(
        ref.str("label").ifBlank { "Verified reference" },
        Icons.Default.Info,
        ref.str("claim"),
    ) {
        go(if (ref.str("source") == "page") Page.DOCUMENT else Page.REPORT, ref.id)
    }
    var show by remember(seq) { mutableStateOf(false) }
    if (card.rows("hypotheses").isNotEmpty())
        Link("Possible causes", Icons.AutoMirrored.Filled.List) { show = !show }
    if (show) card.rows("hypotheses").forEach { Copy(it.str("cause")) }
}

@Composable
private fun FieldModel.UnsentReasons(card: Record?, proposal: ProposalFeedback?) {
    for (draft in unsentStepFields(fields, card, proposal)) key(draft.seq) {
        Panel(Sky) {
            Kicker(
                if (draft.seq == 0) "Unsent details · Unknown step"
                else "Unsent details · Earlier step"
            )
            SelectionContainer { Copy(draft.text, Ink) }
            Link("Dismiss unsent details", danger = true) { draft.names.forEach { set(it, "") } }
        }
    }
}

@Composable
private fun FieldModel.LastResult(latest: VisitCorrection) {
    val result =
        if (latest.unit.isEmpty()) "Last answer · " + singleLine(latest.text)
        else "Last reading · ${latest.text} ${displayUnit(latest.unit)}"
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
            Copy("Correct last result", OnSecondary, 15, true)
        }
    }
}

@Composable
private fun FieldModel.Correction(latest: VisitCorrection?) {
    val edit = editingResult
    if (edit != null) {
        Heading("Correct last result", 21)
        if (latest != null) {
            Kicker("Saved result")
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
            Alert("The result changed. Your correction has not been sent.")
            Kicker("Your unsent edit")
            val draft =
                listOf(field(edit.field), displayUnit(selected))
                    .filter { it.isNotBlank() }
                    .joinToString(" ")
            SelectionContainer { Copy(draft.ifBlank { "No changes entered." }, Ink) }
        } else {
            if (edit.value != null) {
                val units = edit.units(specs)
                if (units.size > 1 || selected !in units) {
                    Options(units.map { it to displayUnit(it) }, selected) { choice ->
                        if (edit.field !in fields) set(edit.field, edit.text)
                        set(edit.unitField, choice)
                    }
                }
                Input(edit.field, "Correct reading (${displayUnit(selected)})")
                if (
                    selected !in units ||
                        (field(edit.field).isNotEmpty() &&
                            specs[selected]?.parse(field(edit.field)) == null)
                ) {
                    Alert("Check the value and unit.", true)
                }
            } else Input(edit.field, "Correct answer", lines = 3)
            val shown = edit.entry(fields, specs)
            if (shown != null && shown.unusual)
                key(shown) {
                    Confirm(
                        "Confirm unusual correction",
                        "Save ${shown.text} ${displayUnit(shown.unit)} outside the usual range?",
                    ) {
                        saveCorrection(edit, shown, confirmed = true)
                    }
                }
            else
                Action("Save correction", false, enabled = shown != null) {
                    if (shown != null) saveCorrection(edit, shown)
                }
        }
        Link("Back to visit") { closeCorrection() }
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
        Kicker("Unsent correction · Earlier result")
        val draft =
            listOf(field(name), displayUnit(field("unit-$name")))
                .filter { it.isNotBlank() }
                .joinToString(" ")
        SelectionContainer { Copy(draft, Ink) }
        Link("Dismiss unsent correction", danger = true) {
            set(name, "")
            set("unit-$name", "")
        }
    }
}
