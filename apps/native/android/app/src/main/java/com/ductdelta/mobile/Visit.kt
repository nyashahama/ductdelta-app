package com.ductdelta.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp

private fun FieldModel.displayUnit(unit: String) = specs[unit]?.label ?: unit
private fun Record.decimal(key:String) = (opt(key) as? Number)?.toString()?.removeSuffix(".0").orEmpty()

private fun FieldModel.observation(kind: String, payload: Record) =
    submit(event(route.id,kind,payload),Route(Page.VISIT,route.id,route.context))

@Composable fun FieldModel.Visit() {
    val view = sessionView(record,workspace.queue)
    val card = currentCard(view)
    val events = view.rows("events")
    val status = view.str("status")
    val id = route.id
    val active = status in listOf("active","concluded") && view.str("job_id") == route.context
    val stopped = events.any(::safetyStop)
    val confirmed = acceptedCause(view)
    if (view.id != id || view.str("job_id") != route.context) {
        Alert("This visit doesn’t match the job. Return to the work order.",true)
        return
    }
    if (route.page == Page.READING) {
        if (card == null || card.int("seq") != route.version) Alert("The check changed. Return to the visit.")
        else Reading(card)
        return
    }
    val symptom = events.firstOrNull { it.str("kind") == "symptom" }?.obj("payload")?.str("text").orEmpty()
    if (symptom.isNotBlank()) Copy(symptom,Muted,16,true)
    if (stopped) Alert("Safety concern reported. Do not perform this check. Consult your lead.",true)
    else if (active && card != null) Step(card)
    else if (active && confirmed != null) Panel(Sky) {
        Kicker("Cause confirmed")
        Heading(confirmed,21)
        Copy("Record the work you completed and how you checked the result.")
    }
    else if (active && awaitingCheck(view)) VisitProgress(id,route.context)
    else if (active && events.any { it.flag("pending") || it.str("kind") == "pending" }) Alert("Waiting to sync this visit.")
    else if (active) {
        Alert("Guidance paused. There’s no verified next check. Consult your lead or record your own findings.")
        if (events.lastOrNull()?.str("kind") == "error") Action("Try guidance again",false) { observation("resumed",obj()) }
    } else Kicker(status.words())
    if (active) {
        Link("Ask a lead",Icons.Default.Email) { go(Page.HELP,id) }
        Link("Record repair",Icons.Default.Build) { perform {
            val job = workspace.get("/jobs/${route.context}")
            open(Route(Page.REPAIR,job.id,job.str("asset_id"),job.int("version")))
        } }
        Heading("Visit notes",21)
        Input("note","Observation","Add a private visit note",2)
        Action("Save note",false,enabled = field("note").isNotBlank()) { observation("note",obj("text" to field("note"))) }
        Photo { bytes -> perform {
            workspace.attach(id,bytes,"photo",obj("caption" to field("note").ifBlank { null }))
            finishSave(listOf(workspace.queue.last()),route)
        } }
        Voice { bytes, duration -> perform {
            workspace.attach(id,bytes,"audio",obj("duration_ms" to duration))
            finishSave(listOf(workspace.queue.last()),route)
        } }
        if (!stopped) Correction(events)
    }
    Heading("Visit log",21)
    events.asReversed().forEach { row ->
        val p = row.obj("payload")
        val kind = row.str("kind")
        val content = if (kind == "correction") p.obj("replacement") else p
        val q = content.obj("quantity")
        val text = joined(content.str("text"),content.str("choice"),content.str("caption"),content.str("reason").words(),
            if (q.length() > 0) "${q.decimal("value")} ${displayUnit(q.str("unit"))}" else "")
        Panel {
            Kicker(joined(kind.words(),if (row.flag("pending")) "Waiting to sync" else format(row.str("created_at"))))
            if (kind == "step_card") {
                val trusted = reviewedCard(row)
                Copy(if (stopped || trusted == null) "Guidance withheld" else trusted.str("title"),Ink,16,true)
            } else Copy(text,Ink)
            if (kind == "photo" && !row.flag("pending")) {
                Link("View photo", Icons.Default.Search) { set("_photo",row.id) }
                if (field("_photo") == row.id) MediaImage(row.id,"/v1/sessions/$id/events/${row.id}/photos/1")
            }
        }
    }
    if (active) {
        Heading("End diagnosis",20)
        Options(listOf("fixed_without_app","wrong_asset","escalated","other").map { it to it.words() },field("end")) { set("end",it) }
        if (field("end").isNotEmpty()) Confirm("End diagnosis","The job stays open. This ends guided checks for this visit.",true) {
            submit(change(id,"/sessions/$id/abandon",obj("event_id" to uuid7(),"reason" to field("end"))),Route(Page.JOB,route.context))
        }
    }
}

@Composable private fun FieldModel.Step(card: Record) {
    val id = route.id
    val seq = card.int("seq")
    val kind = card.str("kind")
    val expected = card.obj("expected")
    Kicker("Step ${card.int("step")}  /  ${kind.words()}")
    card.strings("safety").forEach { Alert(it) }
    Heading(card.str("title"),28)
    Copy(card.str("instruction"),Ink,18)
    if (expected.has("value")) Panel(Sky) {
        Kicker("Expected")
        val range = expected.decimal("tolerance").let { if (it.isEmpty()) "" else " ± $it" }
        Heading(expected.decimal("value") + range + " " + displayUnit(expected.str("unit")))
    }
    if (kind == "conclude") {
        val proposal = card.obj("conclusion")
        Panel(Navy) {
            Kicker("Proposed cause",Mint)
            Heading(proposal.str("cause"),22,White)
            Copy(proposal.str("action"),White)
            for (part in proposal.rows("parts")) Copy(joined(part.str("part_number"),part.str("description")),Sky)
        }
        fun decision(accept: Boolean) {
            val body = obj("event_id" to uuid7(),"card_seq" to seq,"decision" to if (accept) "accept" else "reject",
                "reason" to if (accept) null else field("reason"))
            submit(change(id,"/sessions/$id/conclusion",body))
        }
        Confirm("Accept cause","Confirm your finding. Work performed and service checks must be entered separately.") { decision(true) }
        Input("reason","If you disagree, explain why",lines = 2)
        Action("Reject and continue",false,enabled = field("reason").isNotBlank()) { decision(false) }
    } else {
        if (kind == "test") Action("Enter reading") { go(Page.READING,id,route.context,seq) }
        for (choice in card.strings("choices")) Action(choice,false) {
            observation("answer",obj("for_card_seq" to seq,"choice" to choice))
        }
        if (kind != "test") {
            Input("answer","Your answer",lines = 2)
            Action("Submit answer",enabled = field("answer").isNotEmpty()) {
                observation("answer",obj("for_card_seq" to seq,"text" to field("answer")))
            }
            if (kind == "inspect") {
                Copy("Photo answer",Ink,16,true)
                Photo { bytes -> perform {
                    workspace.attach(id,bytes,"photo",obj("for_card_seq" to seq))
                    finishSave(listOf(workspace.queue.last()),route)
                } }
            }
        }
        var skipping by remember(seq) { mutableStateOf(false) }
        Link("Skip or report a concern",Icons.Default.Warning) { skipping = !skipping }
        if (skipping) {
            Options(listOf("unsafe","no_access","no_tool","not_applicable","other").map { it to it.words() },field("skip")) { set("skip",it) }
            Input("why","Details (optional)")
            Action("Skip check",false,enabled = field("skip").isNotBlank()) {
                observation("skip",obj("for_card_seq" to seq,"reason" to field("skip"),"note" to field("why").ifBlank { null }))
            }
            Options(listOf("wrong_unit_type","already_checked","unsafe_suggestion","inaccurate_citation","other").map { it to it.words() },
                field("feedback")) { set("feedback",it) }
            Action("Request another check",false,enabled = field("feedback").isNotBlank()) {
                observation("feedback",obj("for_card_seq" to seq,"reason" to field("feedback"),"request_alternative" to true,
                    "note" to field("why").ifBlank { null }))
            }
        }
    }
    for (ref in card.rows("citations")) Link(ref.str("label").ifBlank { "Verified reference" },Icons.Default.Info,ref.str("claim")) {
        go(if (ref.str("source") == "page") Page.DOCUMENT else Page.REPORT,ref.id)
    }
    var show by remember(seq) { mutableStateOf(false) }
    if (card.rows("hypotheses").isNotEmpty()) Link("Possible causes",Icons.Default.List) { show = !show }
    if (show) card.rows("hypotheses").forEach { Copy(it.str("cause")) }
}

@Composable private fun FieldModel.Reading(card: Record) {
    val expected = card.obj("expected").str("unit")
    val compatible = specs.filter { expected.isEmpty() || it.value.dimension == specs[expected]?.dimension }
    val unit = field("unit").ifBlank { expected }
    val spec = compatible[unit]
    val raw = field("reading")
    val number = spec?.parse(raw)
    val compact = LocalConfiguration.current.screenHeightDp < 620
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        Box(Modifier.weight(1f)) { Heading(raw.ifEmpty { "—" },if (raw.length > 8) 26 else 36) }
        Copy(spec?.label.orEmpty(),Blue,18,true)
        IconButton({ set("reading",raw.dropLast(1)) }) { Icon(Icons.Default.Clear,"Delete last digit") }
    }
    if (compatible.size > 1) Options(compatible.map { it.key to it.value.label },unit) { set("unit",it) }
    val unusual = number != null && number !in spec.normal
    if (unusual) Alert("Outside the usual range. Check the meter and unit.")
    else if (raw.isNotEmpty() && raw != "-" && number == null && spec != null) Alert("Check the value and unit.",true)
    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        for (keys in listOf("123","456","789","±0.")) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                keys.forEach { digit ->
                    Box(Modifier.weight(1f).clip(rounded).background(Mist).semantics {
                        if (digit == '±') contentDescription = "Change sign"
                        if (digit == '.') contentDescription = "Decimal point"
                    }.clickable(role = Role.Button) {
                        val next = when (digit) {
                            '±' -> if (raw.startsWith("-")) raw.drop(1) else "-$raw"
                            '.' -> if (raw.contains(".")) raw else raw + "."
                            else -> if (raw.count { it.isDigit() } >= 15) raw else raw + digit
                        }
                        set("reading",next)
                    }.heightIn(min = if (compact) 48.dp else 62.dp),contentAlignment = Alignment.Center) { Copy("$digit",Ink,23,true) }
                }
            }
        }
    }
    Action(if (unusual) "Confirm unusual reading" else "Save reading", enabled = number != null) {
        observation("reading",obj("for_card_seq" to route.version,"quantity" to obj("unit" to unit,"value" to number),
            "confirmed_out_of_range" to unusual))
    }
    Copy(card.str("title"),size = 15)
}

@Composable private fun FieldModel.Correction(events: List<Record>) {
    val last = events.lastOrNull { it.str("kind") in listOf("answer","reading","correction","skip") } ?: return
    if (last.flag("pending") || last.str("kind") == "skip") return
    val p = last.obj("payload")
    val prior = if (last.str("kind") == "correction") p.obj("replacement") else p
    val unit = prior.obj("quantity").str("unit")
    var show by remember(last.id) { mutableStateOf(false) }
    Link("Correct last result",Icons.Default.Edit) { show = !show }
    if (show) {
        Input("correct",if (unit.isEmpty()) "Correct answer" else "Correct reading (${displayUnit(unit)})")
        val number = specs[unit]?.parse(field("correct"))
        val unusual = number != null && number !in specs.getValue(unit).normal
        Action(if (unusual) "Confirm unusual correction" else "Save correction",false,
            enabled = if (unit.isEmpty()) field("correct").isNotEmpty() else number != null) {
            val replacement = obj("v" to 1,"for_card_seq" to prior.int("for_card_seq"))
            if (unit.isEmpty()) replacement.put("text",field("correct"))
            else replacement.put("quantity",obj("unit" to unit,"value" to number)).put("confirmed_out_of_range",unusual)
            observation("correction",obj("expected_result_id" to last.id,"corrects_seq" to (p.int("corrects_seq").takeIf { it > 0 } ?: last.int("seq")),
                "replacement" to replacement))
        }
    }
}
