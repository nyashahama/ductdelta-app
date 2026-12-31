package com.ductdelta.mobile

import android.app.DatePickerDialog
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List as EvidenceList
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.text.input.KeyboardType
import java.time.LocalDate
import java.time.ZoneId

// Allow for seven day columns, six weeks, the month header and the dialog
// actions. On short windows Android can clip the grid without letting it scroll.
internal fun useDateWheels(widthDp: Float, heightDp: Float, fontScale: Float) =
    widthDp < 352 || heightDp < 600 || fontScale > 1.3f

@Composable
private fun FieldModel.PlanDateField(plan: Record) {
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    var calendar by remember(route) { mutableStateOf<PlanCalendar?>(null) }
    Input(
        "update_by", PlanStrings.date, PlanStrings.dateHint,
        keyboard = KeyboardType.Number,
        accessory = {
            IconButton(
                onClick = {
                    focus.clearFocus()
                    calendar = planCalendar(field("update_by"), plan, companyDay())
                },
                enabled = !busy,
            ) { Icon(Icons.Default.DateRange, PlanStrings.calendar, tint = Blue) }
        },
        onDone = {},
    )
    calendar?.let { dates ->
        val window = LocalWindowInfo.current.containerSize
        val display = LocalDensity.current
        val wheels = useDateWheels(
            window.width / display.density, window.height / display.density, display.fontScale,
        )
        // A change of picker must keep the tentative selection separate from
        // the typed draft. Only the dialog's OK action can change the field.
        var selection by remember(dates) { mutableStateOf(dates.selection) }
        val calendarDialog = remember(context, dates, wheels, display.fontScale) {
            val initial = selection
            val dialog = DatePickerDialog(
                context, if (wheels) R.style.FieldDateWheels else R.style.FieldCalendar,
                { _, year, month, day ->
                    if (!busy) set("update_by", LocalDate.of(year, month + 1, day).toString())
                },
                initial.year, initial.monthValue - 1, initial.dayOfMonth,
            )
            // Android expects local milliseconds for the bounds, but the chosen
            // year, month and day are already in company time.
            val device = ZoneId.systemDefault()
            val picker = dialog.datePicker
            val initialMillis = initial.atStartOfDay(device).toInstant().toEpochMilli()
            if (initialMillis > picker.maxDate) picker.maxDate = initialMillis
            picker.minDate = dates.minimum.atStartOfDay(device).toInstant().toEpochMilli()
            picker.updateDate(initial.year, initial.monthValue - 1, initial.dayOfMonth)
            picker.setOnDateChangedListener { _, year, month, day ->
                selection = LocalDate.of(year, month + 1, day)
            }
            dialog
        }
        DisposableEffect(calendarDialog) {
            calendarDialog.setOnDismissListener { calendar = null }
            calendarDialog.show()
            onDispose {
                calendarDialog.setOnDismissListener(null)
                calendarDialog.dismiss()
            }
        }
        DimWorkspace(calendarDialog.window)
    }
}

private fun peopleChoices(people: Collection<Record>): List<Pair<String, String>> {
    val names = people.groupingBy { it.str("name") to it.str("role") }.eachCount()
    return people.map { person ->
        val name = person.str("name")
        val role = person.str("role")
        val duplicate = (names[name to role] ?: 0) > 1
        val title =
            when (role) {
                "admin" -> AccountStrings.admin
                "lead" -> AccountStrings.lead
                else -> ""
            }
        person.id to joined(name, title, if (duplicate) person.id.takeLast(6) else "")
    }
}

private fun dateProblem(date: String, plan: Record, today: String): String? {
    if (date < today) return PlanStrings.chooseDate
    if (plan.flag("overdue") && date <= plan.str("update_by")) return PlanStrings.pastDue
    return null
}

private fun openQuestion(row: Record) = row.str("status") in listOf("sent", "acknowledged")

private fun sameQuestion(receipt: Record, row: Record) =
    listOf("id", "session_id", "job_id", "requested_by", "recipient_id").all {
        row.str(it).isNotEmpty() && receipt.str(it) == row.str(it)
    }

// Offer manual selection only after a verified clipboard write failed for this message.
@Composable
fun FieldModel.HandoffText(text: String, target: CopyTarget) {
    if (copyResult?.allowsSelection(target) == true) SelectionContainer { Copy(text, Ink) }
    else Copy(text, Ink)
}

@Composable
fun FieldModel.PlanSummary(state: Record) {
    val plan = state.obj("pending")
    val date = plan.str("update_by")
    val asset = if (route.page == Page.PLAN) route.context else record.str("asset_id")
    val context = LocalContext.current
    Panel(Sky) {
        Kicker(PlanStrings.saved)
        val result = outcomes.toMap()[plan.str("result")].orEmpty()
        Copy(joined(plan.str("owner_name"), PlanStrings.updateBy(date)), Ink, 16, true)
        if (plan.flag("overdue") || date < companyDay()) Alert(PlanStrings.overdue)
        if (!plan.flag("owner_active")) Alert(PlanStrings.chooseOwner)
        val update = customerUpdate(state, route.id, asset, companyDay())
        if (
            !workspace.offline &&
                !state.flag("blocked") &&
                assignedWork(state.obj("job"), user.id) &&
                update != null
        ) {
            Heading(PlanStrings.customerUpdate, 20)
            HandoffText(update, CopyTarget.FOLLOW_UP)
            Copy(PlanStrings.reviewSharing, size = 15)
            Action(PlanStrings.copy, enabled = !busy) { recheckPlan(state) { copyLocally(context, it) } }
            copyResult?.messageFor(CopyTarget.FOLLOW_UP)?.let { CopyStatus(it) }
        } else {
            Heading(result, 20)
            Copy(plan.str("summary"), Ink)
            Copy(PlanStrings.next(plan.str("next_action")))
        }
    }
}

@Composable
private fun FieldModel.Message(row: Record) {
    Panel {
        val sent = row.str("requested_at")
        Kicker(joined(LeadStrings.sent, leadTime(sent, zone)))
        Copy(
            joined(row.str("reference"), row.str("site"), row.str("equipment"), row.str("serial")),
            size = 15,
        )
        Copy(row.str("requester_name") + " → " + row.str("recipient_name"), Ink, 16, true)
        SelectionContainer { Copy(row.str("question"), Ink, 18) }
        if (
            row.str("acknowledged_at").isNotEmpty() &&
                row.str("acknowledged_at") != row.str("answered_at")
        ) {
            val time = leadTime(row.str("acknowledged_at"), zone, sent)
            Copy(LeadStrings.acknowledgedAt(time), size = 15)
        }
        if (row.str("status") == "cancelled") {
            val time = leadTime(row.str("cancelled_at"), zone, sent)
            Copy(joined(LeadStrings.cancelled, time))
        } else if (row.str("status") == "ended") Copy(LeadStrings.ended)
        else if (row.str("status") == "answered" && row.str("reply").isNotBlank()) {
            val time = leadTime(row.str("answered_at"), zone, sent)
            HorizontalDivider(color = Border)
            Kicker(LeadStrings.replyFrom(row.str("recipient_name"), time))
            SelectionContainer { Copy(row.str("reply"), Ink, 17, true) }
        } else if (route.page == Page.HELP && openQuestion(row)) {
            if (!row.flag("recipient_active")) Alert(LeadStrings.unavailable)
            else
                Copy(
                    if (row.str("status") == "sent") LeadStrings.waitingAck
                    else LeadStrings.waitingReply
                )
        }
    }
}

private fun FieldModel.stableId(summary: String): String {
    if (field("_fingerprint") != summary || field("_key").isBlank()) {
        set("_key", uuid7())
        set("_fingerprint", summary)
    }
    if (!flush()) throw ServiceError(0, LeadStrings.saveDraft)
    return field("_key")
}

@Composable
private fun FieldModel.DiscardDraft() {
    Confirm(DraftStrings.discard, DraftStrings.removeEdits, true) {
        perform {
            workspace.saveDraft(route.draft, null)
            clearForm()
        }
    }
}

@Composable
private fun FieldModel.UnsentMessage(key: String) {
    if (field(key).isNotEmpty() || (key == "question" && field("recipient").isNotEmpty())) {
        Panel {
            Kicker(DraftStrings.unsentDraft)
            Copy(DraftStrings.unavailable)
            if (field(key).isNotEmpty()) {
                SelectionContainer { Copy(field(key), Ink) }
                ClipboardAction(DraftStrings.copy, field(key))
            }
            DiscardDraft()
        }
    }
}

// A follow-up read can fail even after a confirmed send or cancellation.
private fun FieldModel.showReceipt(receipt: Record, message: String) {
    val older = record.rows("requests").filter { it.id != receipt.id }
    record = record.adding(obj("requests" to org.json.JSONArray(listOf(receipt) + older)))
    notice = message
}

@Composable
private fun FieldModel.AskLead() {
    val saved = record.flag("saved") || workspace.offline
    val requests =
        record.rows("requests").filter {
            it.str("session_id") == route.id &&
                it.str("requested_by") == user.id &&
                (!saved || (it.str("status") == "answered" && it.str("reply").isNotBlank()))
        }
    val waiting = requests.any(::openQuestion)
    if (saved) {
        Heading(LeadStrings.savedReplies)
        Copy(if (requests.isEmpty()) LeadStrings.emptyReplies else LeadStrings.staleReplies)
    }
    requests.firstOrNull()?.let { latest ->
        Message(latest)
        if (!saved && openQuestion(latest))
            key(latest.id) {
                Confirm(
                    LeadStrings.cancel,
                    LeadStrings.cancelQuestion(latest.str("recipient_name")),
                    dangerous = true,
                    primary = false,
                ) {
                    perform {
                        val receipt =
                            workspace.request("${route.path}/${latest.id}/cancel", "POST", obj())
                        if (!sameQuestion(receipt, latest) || receipt.str("status") != "cancelled")
                            throw ServiceError(0, LeadStrings.unconfirmedCancellation)
                        showReceipt(receipt, LeadStrings.cancelledNotice)
                        load()
                    }
                }
            }
    }
    if (saved || record.flag("active")) Copy(LeadStrings.urgent) else Copy(LeadStrings.closed)
    if (saved || (record.flag("active") && !waiting)) QuestionForm(saved)
    else UnsentMessage("question")
    if (requests.size > 1) {
        Heading(LeadStrings.earlier, 20)
        requests.drop(1).forEach { Message(it) }
    }
}

@Composable
private fun FieldModel.QuestionForm(saved: Boolean) {
    val recipients =
        peopleChoices(
            record.rows("recipients").filter {
                it.id.isNotEmpty() &&
                    it.id != user.id &&
                    it.str("role") in listOf("lead", "admin") &&
                    it.str("name").isNotBlank()
            }
        )
    val selected = recipients.firstOrNull { it.first == field("recipient") }
    if (saved) {
        Heading(LeadStrings.draftQuestion)
        Copy(LeadStrings.reconnectToSend)
    } else {
        Heading(LeadStrings.chooseLead)
        if (recipients.isEmpty()) Alert(LeadStrings.noLead)
        else {
            Copy(LeadStrings.sharedData)
            Options(recipients, field("recipient")) { if (!busy) set("recipient", it) }
            if (selected == null && field("recipient").isNotEmpty())
                Alert(LeadStrings.unavailableRecipient)
        }
    }
    Input("question", LeadStrings.question, LeadStrings.questionHint, 4)
    val question = field("question")
    val tooLong = question.codePointCount(0, question.length) > 1000
    if (tooLong) Alert(LeadStrings.questionLength)
    if (saved) {
        Action(PlanStrings.saveDraft, enabled = !busy && question.isNotEmpty()) {
            if (flush()) back()
        }
    } else {
        if (selected != null) Copy(LeadStrings.sendTo(selected.second), Ink, 16, true)
        Action(
            LeadStrings.sendQuestion,
            enabled = !busy && selected != null && question.isNotEmpty() && !tooLong,
        ) {
            perform {
                val person = required("recipient", LeadStrings.requiredRecipient)
                if (selected == null || selected.first != person || field("question") != question)
                    throw ServiceError(0, LeadStrings.reviewQuestion)
                val key = stableId(person + question)
                val receipt =
                    workspace.request(
                        route.path,
                        "POST",
                        obj("id" to key, "recipient_id" to person, "question" to question),
                    )
                if (!sentQuestion(receipt, key, route.id, user.id, person, question))
                    throw ServiceError(0, LeadStrings.unconfirmedQuestion)
                showReceipt(receipt, LeadStrings.questionSent(selected.second))
                workspace.saveDraft(route.draft, null)
                clearForm()
                load()
            }
        }
    }
    if (question.isNotEmpty() || field("recipient").isNotEmpty()) DiscardDraft()
}

@Composable
fun FieldModel.Handoff() {
    val id = route.id
    when (route.page) {
        Page.PLAN -> FollowUp()
        Page.HELP -> AskLead()
        Page.INBOX -> {
            if (workspace.offline) {
                Alert(LeadStrings.reconnect)
                return
            }
            val items =
                record.rows("items").filter {
                    it.str("recipient_id") == user.id && openQuestion(it)
                }
            if (items.isEmpty()) Copy(LeadStrings.empty) else Copy(LeadStrings.oldestFirst)
            items.forEach { row ->
                val status =
                    if (row.str("status") == "sent") LeadStrings.newQuestion
                    else LeadStrings.acknowledged
                val time = joined(status, leadTime(row.str("requested_at"), zone))
                val unit =
                    joined(
                        row.str("reference"),
                        row.str("site"),
                        row.str("equipment"),
                        row.str("serial"),
                    )
                val detail =
                    listOf(time, unit, row.str("question"))
                        .filter { it.isNotBlank() }
                        .joinToString("\n")
                Link(row.str("requester_name"), Icons.Default.Email, detail) {
                    go(Page.REPLY, row.id)
                }
            }
            if (record.flag("more"))
                Action(LeadStrings.more, false) {
                    perform {
                        val old = record.rows("items")
                        val page = workspace.get("/help?offset=${old.size}", false)
                        record = page.put("items", org.json.JSONArray(old + page.rows("items")))
                    }
                }
        }
        Page.REPLY -> {
            val row = record
            if (
                row.id != id ||
                    row.str("recipient_id") != user.id ||
                    row.str("session_id").isEmpty() ||
                    row.str("job_id").isEmpty()
            ) {
                Alert(LeadStrings.missingRequest)
                return
            }
            if (workspace.offline) {
                Alert(LeadStrings.reconnectToReply)
                UnsentMessage("reply")
                return
            }
            Message(row)
            Link(
                Page.EVIDENCE.title,
                Icons.AutoMirrored.Filled.EvidenceList,
                LeadStrings.reviewEvidence,
            ) {
                go(Page.EVIDENCE, row.str("session_id"), row.str("job_id"))
            }
            if (row.str("status") == "sent")
                Action(LeadStrings.acknowledge, false) {
                    perform {
                        val receipt =
                            workspace.request(
                                "${route.path}/respond",
                                "POST",
                                obj("action" to "acknowledge"),
                            )
                        if (!sameQuestion(receipt, row) || receipt.str("acknowledged_at").isEmpty())
                            throw ServiceError(0, LeadStrings.unconfirmedAck)
                        load()
                    }
                }
            if (openQuestion(row)) {
                Copy(LeadStrings.replyTo(row.str("requester_name")))
                Input("reply", LeadStrings.reply, LeadStrings.replyHint, 4)
                val reply = field("reply")
                val tooLong = reply.codePointCount(0, reply.length) > 2000
                if (tooLong) Alert(LeadStrings.replyLength)
                Action(LeadStrings.sendReply, enabled = !busy && reply.isNotEmpty() && !tooLong) {
                    perform {
                        val text = required("reply", LeadStrings.requiredReply)
                        if (!flush()) throw ServiceError(0, LeadStrings.saveDraft)
                        val receipt =
                            workspace.request(
                                "${route.path}/respond",
                                "POST",
                                obj("action" to "reply", "reply" to text),
                            )
                        if (!sameQuestion(receipt, row) || !sentReply(receipt, id, user.id, text))
                            throw ServiceError(0, LeadStrings.unconfirmedReply)
                        workspace.saveDraft(route.draft, null)
                        clearForm()
                        open(Route(Page.INBOX))
                        notice = LeadStrings.replySent(row.str("requester_name"))
                    }
                }
                if (reply.isNotEmpty()) DiscardDraft()
            } else UnsentMessage("reply")
        }
        else -> Unit
    }
}

@Composable
private fun FieldModel.FollowUp() {
    val plan = record.obj("pending")
    val job = record.obj("job")
    val current = workspace.planRoute(job, route.id)
    val blocked = current == null || route.version <= 0 || record.flag("blocked")
    val stale = blocked || current != route
    val offline = record.flag("offline")
    if (job.str("external_ref").isNotEmpty()) Kicker(job.str("external_ref"))
    if (!blocked && plan.has("result") && (!editingPlan || stale)) PlanSummary(record)
    if (offline) Alert(PlanStrings.offline)
    if (blocked) Alert(PlanStrings.checkAssignment) else if (stale) Alert(PlanStrings.jobChanged)
    if (reviewDraft && (stale || (!editingPlan && !offline))) {
        Panel {
            Kicker(DraftStrings.unsentDraft)
            Heading(outcomes.toMap()[field("result")] ?: PlanStrings.noResult, 20)
            val person =
                peopleChoices(record.rows("owners")).firstOrNull { it.first == field("owner_id") }
            Copy(
                person?.let { PlanStrings.owner(it.second) }
                    ?: if (field("owner_id").isEmpty()) PlanStrings.noOwner
                    else PlanStrings.ownerUnavailable
            )
            Copy(
                if (field("update_by").isEmpty()) PlanStrings.noDate
                else PlanStrings.updateBy(field("update_by"))
            )
            Kicker(PlanStrings.service)
            SelectionContainer { Copy(field("summary").ifEmpty { PlanStrings.noSummary }, Ink) }
            Kicker(PlanStrings.nextStep)
            SelectionContainer {
                Copy(field("next_action").ifEmpty { PlanStrings.noNextStep }, Ink)
            }
            DiscardDraft()
        }
    }
    if (stale) return
    if (!offline && !editingPlan && (reviewDraft || plan.has("result"))) {
        if (reviewDraft) Action(PlanStrings.resume, enabled = !busy) { editingPlan = true }
        else
            Action(PlanStrings.edit, enabled = !busy) {
                for (name in planFields) set(name, plan.str(name))
                editingPlan = true
            }
        return
    }
    val selected = field("result")
    val owner =
        field("owner_id").ifEmpty { if (offline || reviewDraft) "" else job.str("assigned_to") }
    Heading(PlanStrings.reason)
    Options(outcomes, selected) {
        if (!busy) {
            editingPlan = true
            set("result", it)
        }
    }
    Input("summary", PlanStrings.summary, PlanStrings.summaryHint, 3)
    Input("next_action", PlanStrings.nextStep, PlanStrings.nextStepHint, 2)
    if (!offline) {
        Copy(PlanStrings.ownerHint, Ink, 16, true)
        Options(peopleChoices(record.rows("owners")), owner) { if (!busy) set("owner_id", it) }
        if (record.rows("owners").none { it.id == owner }) Alert(PlanStrings.chooseActiveOwner)
    }
    PlanDateField(plan)
    val dateValue = planDate(field("update_by"))
    dateValue?.let { dateProblem(it, plan, companyDay()) }?.let { Alert(it) }
    val focus = LocalFocusManager.current
    Options(
        listOf(companyDay() to PlanStrings.today, companyDay(1) to PlanStrings.tomorrow),
        dateValue.orEmpty(),
    ) {
        if (!busy) {
            focus.clearFocus()
            set("update_by", it)
        }
    }
    Copy(PlanStrings.dateHelp(zone.id))
    if (offline) Action(PlanStrings.saveDraft, enabled = !busy) { if (flush()) back() }
    else
        Action(PlanStrings.save, enabled = !busy) {
            perform {
                if (
                    record.flag("offline") ||
                        record.flag("blocked") ||
                        workspace.planRoute(record.obj("job"), route.id) != route
                )
                    throw ServiceError(0, PlanStrings.checkJob)
                if (selected !in outcomes.toMap() || record.rows("owners").none { it.id == owner })
                    throw ServiceError(0, PlanStrings.selectOwner)
                val date = planDate(field("update_by"))
                if (date == null) throw ServiceError(0, PlanStrings.invalidDate)
                dateProblem(date, plan, companyDay())?.let { throw ServiceError(0, it) }
                val summary = required("summary", PlanStrings.requiredSummary)
                val next = required("next_action", PlanStrings.requiredNextStep)
                if (
                    summary.codePointCount(0, summary.length) > 1000 ||
                        next.codePointCount(0, next.length) > 500
                )
                    throw ServiceError(0, PlanStrings.tooLong)
                if (field("owner_id").isEmpty()) set("owner_id", owner)
                val body =
                    obj(
                        "result" to selected,
                        "owner_id" to owner,
                        "summary" to summary,
                        "next_action" to next,
                        "update_by" to date,
                    )
                workspace.submitPlan(route, body, stableId(body.toString()))
                clearForm()
                open(Route(Page.JOB, route.id))
            }
        }
}
