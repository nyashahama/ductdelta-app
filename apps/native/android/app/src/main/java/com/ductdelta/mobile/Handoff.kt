package com.ductdelta.mobile

import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List as EvidenceList
import androidx.compose.material.icons.filled.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext

private fun peopleChoices(people: Collection<Record>): List<Pair<String, String>> {
    val names = people.groupingBy { it.str("name") to it.str("role") }.eachCount()
    return people.map { person ->
        val name = person.str("name")
        val role = person.str("role")
        val duplicate = (names[name to role] ?: 0) > 1
        val title =
            when (role) {
                "admin" -> "Administrator"
                "lead" -> "Lead"
                else -> ""
            }
        person.id to joined(name, title, if (duplicate) person.id.takeLast(6) else "")
    }
}

private fun dateProblem(date: String, plan: Record, today: String): String? {
    if (date < today) return "Choose today or a later date in company time."
    if (plan.flag("overdue") && date <= plan.str("update_by"))
        return "The office marked this update overdue. Choose a later date."
    return null
}

private fun openQuestion(row: Record) = row.str("status") in listOf("sent", "acknowledged")

private fun sameQuestion(receipt: Record, row: Record) =
    listOf("id", "session_id", "job_id", "requested_by", "recipient_id").all {
        row.str(it).isNotEmpty() && receipt.str(it) == row.str(it)
    }

@Composable
fun FieldModel.PlanSummary(state: Record) {
    val plan = state.obj("pending")
    val date = plan.str("update_by")
    val asset = if (route.page == Page.PLAN) route.context else record.str("asset_id")
    val context = LocalContext.current
    Panel(Sky) {
        Kicker("Saved follow-up")
        val result = outcomes.toMap()[plan.str("result")].orEmpty()
        Copy(joined(plan.str("owner_name"), "Update by $date"), Ink, 16, true)
        if (plan.flag("overdue") || date < companyDay()) Alert("Customer update overdue")
        if (!plan.flag("owner_active")) Alert("Choose a new owner.")
        val update = customerUpdate(state, route.id, asset, companyDay())
        if (
            !workspace.offline &&
                !state.flag("blocked") &&
                assignedWork(state.obj("job"), user.id) &&
                update != null
        ) {
            Heading("Customer update", 20)
            if (copyResult.isNotEmpty() && copyResult != "Copied")
                SelectionContainer { Copy(update, Ink) }
            else Copy(update, Ink)
            Copy("Review before sharing. Copying sends nothing.", size = 15)
            Action("Copy customer update", false) {
                recheckPlan(state) { copyLocally(context, it) }
            }
            if (copyResult.isNotEmpty()) Copy(copyResult, Ink, 16, true)
        } else {
            Heading(result, 20)
            Copy(plan.str("summary"), Ink)
            Copy("Next step: " + plan.str("next_action"))
        }
    }
}

@Composable
private fun FieldModel.Message(row: Record) {
    Panel {
        Kicker(joined("Sent", format(row.str("requested_at")), zone.id))
        Copy(
            joined(row.str("reference"), row.str("site"), row.str("equipment"), row.str("serial")),
            size = 15,
        )
        Copy(row.str("requester_name") + " → " + row.str("recipient_name"), Ink, 16, true)
        SelectionContainer { Copy(row.str("question"), Ink, 18) }
        if (
            row.str("acknowledged_at").isNotEmpty() &&
                row.str("acknowledged_at") != row.str("answered_at")
        )
            Copy("Acknowledged · " + format(row.str("acknowledged_at")), size = 15)
        if (row.str("status") == "cancelled")
            Copy(joined("Cancelled", format(row.str("cancelled_at"))))
        else if (row.str("status") == "ended") Copy("Visit ended without a reply.")
        else if (row.str("status") == "answered" && row.str("reply").isNotBlank()) {
            Kicker(
                "Reply from " + row.str("recipient_name") + " · " + format(row.str("answered_at"))
            )
            SelectionContainer { Copy(row.str("reply"), Ink, 17, true) }
        } else if (route.page == Page.HELP && openQuestion(row)) {
            if (!row.flag("recipient_active"))
                Alert("This person is unavailable. Cancel the request to choose another lead.")
            else
                Copy(
                    if (row.str("status") == "sent") "Waiting for acknowledgement."
                    else "Waiting for a reply."
                )
        }
    }
}

private fun FieldModel.stableId(summary: String): String {
    if (field("_fingerprint") != summary || field("_key").isBlank()) {
        set("_key", uuid7())
        set("_fingerprint", summary)
    }
    if (!flush()) throw ServiceError(0, "Save your draft before sending.")
    return field("_key")
}

@Composable
private fun FieldModel.DiscardDraft() {
    Confirm("Discard draft", "Remove your unsent edits from this phone?", true) {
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
            Kicker("Unsent draft")
            Copy("You can’t send this draft now.")
            if (field(key).isNotEmpty()) {
                SelectionContainer { Copy(field(key), Ink) }
                ClipboardAction("Copy draft", field(key))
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
        Heading("Saved replies")
        Copy(
            if (requests.isEmpty()) "No replies saved on this phone."
            else "These replies may be out of date."
        )
    }
    requests.firstOrNull()?.let { latest ->
        Message(latest)
        if (!saved && openQuestion(latest))
            key(latest.id) {
                Confirm(
                    "Cancel request",
                    "Remove this question from ${latest.str("recipient_name")}’s inbox? The visit keeps a record.",
                    true,
                ) {
                    perform {
                        val receipt =
                            workspace.request("${route.path}/${latest.id}/cancel", "POST", obj())
                        if (!sameQuestion(receipt, latest) || receipt.str("status") != "cancelled")
                            throw ServiceError(
                                0,
                                "Couldn’t verify the cancellation. Refresh to check the request.",
                            )
                        showReceipt(receipt, "Request cancelled.")
                        load()
                    }
                }
            }
    }
    if (saved || record.flag("active"))
        Copy(
            "This goes to an in-app inbox. For urgent help, use your company’s direct contact procedure."
        )
    else Copy("This visit has ended. New questions are closed.")
    if (saved || (record.flag("active") && !waiting)) QuestionForm(saved)
    else UnsentMessage("question")
    if (requests.size > 1) {
        Heading("Earlier requests", 20)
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
        Heading("Draft a question")
        Copy(
            "Reconnect to check requests, choose a lead and send. Reconnecting won’t send your draft."
        )
    } else {
        Heading("Choose a lead")
        if (recipients.isEmpty()) Alert("No available lead. Contact your office.")
        else {
            Copy("Your lead can see synced readings, notes and photos from this visit.")
            Options(recipients, field("recipient")) { if (!busy) set("recipient", it) }
            if (selected == null && field("recipient").isNotEmpty())
                Alert("Your recipient is unavailable. Choose another lead.")
        }
    }
    Input("question", "Question", "What did you check and what’s unclear?", 4)
    val question = field("question")
    val tooLong = question.codePointCount(0, question.length) > 1000
    if (tooLong) Alert("Use up to 1,000 characters for your question.")
    if (saved) {
        Action("Save draft", enabled = !busy && question.isNotEmpty()) { if (flush()) back() }
    } else {
        if (selected != null) Copy("Send to " + selected.second, Ink, 16, true)
        Action(
            "Send question",
            enabled = !busy && selected != null && question.isNotEmpty() && !tooLong,
        ) {
            perform {
                val person = required("recipient", "a recipient")
                if (selected == null || selected.first != person || field("question") != question)
                    throw ServiceError(0, "Review the question and recipient before sending.")
                val key = stableId(person + question)
                val receipt =
                    workspace.request(
                        route.path,
                        "POST",
                        obj("id" to key, "recipient_id" to person, "question" to question),
                    )
                if (!sentQuestion(receipt, key, route.id, user.id, person, question))
                    throw ServiceError(0, "Couldn’t verify the request.")
                showReceipt(receipt, "Question sent to " + selected.second)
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
                Alert("Reconnect to check your inbox.")
                return
            }
            val items =
                record.rows("items").filter {
                    it.str("recipient_id") == user.id && openQuestion(it)
                }
            if (items.isEmpty()) Copy("No waiting questions.")
            else Copy("Oldest first. Open a question to review it before acknowledging.")
            items.forEach { row ->
                val status = if (row.str("status") == "sent") "New" else "Acknowledged"
                val time = joined(status, format(row.str("requested_at")), zone.id)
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
                Action("More questions", false) {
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
                Alert("This request is unavailable.")
                return
            }
            if (workspace.offline) {
                Alert("Reconnect to check this question before replying.")
                UnsentMessage("reply")
                return
            }
            Message(row)
            Link(
                "Visit evidence",
                Icons.AutoMirrored.Filled.EvidenceList,
                "Review synced readings, notes and photos.",
            ) {
                go(Page.EVIDENCE, row.str("session_id"), row.str("job_id"))
            }
            if (row.str("status") == "sent")
                Action("Acknowledge", false) {
                    perform {
                        val receipt =
                            workspace.request(
                                "${route.path}/respond",
                                "POST",
                                obj("action" to "acknowledge"),
                            )
                        if (!sameQuestion(receipt, row) || receipt.str("acknowledged_at").isEmpty())
                            throw ServiceError(
                                0,
                                "Couldn’t verify acknowledgement. Refresh to check the request.",
                            )
                        load()
                    }
                }
            if (openQuestion(row)) {
                Copy(
                    "Reply to " +
                        row.str("requester_name") +
                        " in DuctDelta. Your reply stays separate from the service report."
                )
                Input("reply", "Reply", "Describe the next safe step.", 4)
                val reply = field("reply")
                val tooLong = reply.codePointCount(0, reply.length) > 2000
                if (tooLong) Alert("Use up to 2,000 characters for your reply.")
                Action("Send reply", enabled = !busy && reply.isNotEmpty() && !tooLong) {
                    perform {
                        val text = required("reply", "a reply")
                        if (!flush()) throw ServiceError(0, "Save your draft before sending.")
                        val receipt =
                            workspace.request(
                                "${route.path}/respond",
                                "POST",
                                obj("action" to "reply", "reply" to text),
                            )
                        if (!sameQuestion(receipt, row) || !sentReply(receipt, id, user.id, text))
                            throw ServiceError(0, "Couldn’t verify this reply.")
                        workspace.saveDraft(route.draft, null)
                        clearForm()
                        open(Route(Page.INBOX))
                        notice = "Reply sent to " + row.str("requester_name")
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
    if (offline)
        Alert(
            "The office plan and owners are unavailable. Save a draft and reconnect to review it."
        )
    if (blocked) Alert("Check the assignment, job status and unsent changes before editing.")
    else if (stale)
        Alert(
            "The job or unit changed. Review the current work order before starting another plan."
        )
    if (reviewDraft && (stale || (!editingPlan && !offline))) {
        Panel {
            Kicker("Unsent draft")
            Heading(outcomes.toMap()[field("result")] ?: "No result chosen", 20)
            val person =
                peopleChoices(record.rows("owners")).firstOrNull { it.first == field("owner_id") }
            Copy(
                person?.let { "Owner · " + it.second }
                    ?: if (field("owner_id").isEmpty()) "No owner chosen" else "Owner unavailable"
            )
            Copy(
                if (field("update_by").isEmpty()) "No update date chosen"
                else "Update by " + field("update_by")
            )
            Kicker("Work done and current service")
            SelectionContainer { Copy(field("summary").ifEmpty { "No summary yet" }, Ink) }
            Kicker("Next step")
            SelectionContainer { Copy(field("next_action").ifEmpty { "No next step yet" }, Ink) }
            DiscardDraft()
        }
    }
    if (stale) return
    if (!offline && !editingPlan && (reviewDraft || plan.has("result"))) {
        if (reviewDraft) Action("Continue draft", enabled = !busy) { editingPlan = true }
        else
            Action("Edit follow-up", enabled = !busy) {
                for (name in planFields) set(name, plan.str(name))
                editingPlan = true
            }
        return
    }
    val selected = field("result")
    val owner =
        field("owner_id").ifEmpty { if (offline || reviewDraft) "" else job.str("assigned_to") }
    Heading("Why is this open?")
    Options(outcomes, selected) {
        if (!busy) {
            editingPlan = true
            set("result", it)
        }
    }
    Input("summary", "Customer summary", "What did you do? Is service restored?", 3)
    Input("next_action", "Next step", "What needs to happen?", 2)
    if (!offline) {
        Copy("Who owns the next step?", Ink, 16, true)
        Options(peopleChoices(record.rows("owners")), owner) { if (!busy) set("owner_id", it) }
        if (record.rows("owners").none { it.id == owner })
            Alert("Choose an active owner before saving.")
    }
    Input("update_by", "Update customer by", "YYYY-MM-DD")
    planDate(field("update_by"))?.let { dateProblem(it, plan, companyDay()) }?.let { Alert(it) }
    Options(listOf(companyDay() to "Today", companyDay(1) to "Tomorrow"), field("update_by")) {
        if (!busy) set("update_by", it)
    }
    Copy(
        "Use eight digits, year first. Dates follow " +
            zone.id +
            ". Saving a follow-up keeps the job open."
    )
    if (offline) Action("Save draft", enabled = !busy) { if (flush()) back() }
    else
        Action("Save follow-up", enabled = !busy) {
            perform {
                if (
                    record.flag("offline") ||
                        record.flag("blocked") ||
                        workspace.planRoute(record.obj("job"), route.id) != route
                )
                    throw ServiceError(
                        0,
                        "Review the current work order before saving this follow-up.",
                    )
                if (selected !in outcomes.toMap() || record.rows("owners").none { it.id == owner })
                    throw ServiceError(0, "Select a reason and active owner.")
                val date = planDate(field("update_by"))
                if (date == null)
                    throw ServiceError(0, "Enter today or a later date as YYYY-MM-DD.")
                dateProblem(date, plan, companyDay())?.let { throw ServiceError(0, it) }
                val summary = required("summary", "a customer summary")
                val next = required("next_action", "the next step")
                if (
                    summary.codePointCount(0, summary.length) > 1000 ||
                        next.codePointCount(0, next.length) > 500
                )
                    throw ServiceError(
                        0,
                        "Use up to 1,000 characters for the summary and 500 for the next step.",
                    )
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
