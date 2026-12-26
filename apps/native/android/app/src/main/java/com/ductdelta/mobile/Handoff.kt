package com.ductdelta.mobile

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.runtime.*
import java.time.LocalDate

private val outcomes = listOf("awaiting_part" to "Waiting for a part", "awaiting_approval" to "Waiting for approval",
    "temporary" to "Temporary work","unable_to_verify" to "Unable to verify","needs_lead" to "Lead review needed")

@Composable fun FieldModel.PlanSummary(plan: Record) {
    val date = plan.str("update_by")
    Panel(Sky) {
        Kicker("Saved follow-up")
        val result = outcomes.toMap()[plan.str("result")].orEmpty()
        Heading(result,20)
        Copy(plan.str("summary"),Ink)
        Copy("Next step: " + plan.str("next_action"))
        Copy(joined(plan.str("owner_name"),"Update by $date"),Ink,16,true)
        if (plan.flag("overdue") || date < LocalDate.now(zone).toString()) Alert("Customer update overdue")
        if (!plan.flag("owner_active")) Alert("Choose a new owner.")
        ClipboardAction("Copy customer update","$result. ${plan.str("summary")}\nNext step: ${plan.str("next_action")}\nWe’ll update you by $date.")
    }
}

@Composable private fun FieldModel.Message(row: Record) {
    Panel {
        Kicker(joined(row.str("status").words(),format(row.str("requested_at")),zone.id))
        Copy(joined(row.str("reference"),row.str("site"),row.str("equipment"),row.str("serial")), size = 15)
        Copy(row.str("requester_name") + " → " + row.str("recipient_name"),Ink,16,true)
        Copy(row.str("question"),Ink,18)
        if (row.str("reply").isNotBlank()) {
            Kicker("Reply · " + format(row.str("answered_at")))
            Copy(row.str("reply"),Ink,17,true)
        }
    }
}

private fun FieldModel.stableId(summary: String): String {
    if (field("_fingerprint") != summary || field("_key").isBlank()) {
        set("_key",uuid7())
        set("_fingerprint",summary)
    }
    if (!flush()) throw ServiceError(0,"Save your draft before sending.")
    return field("_key")
}

@Composable fun FieldModel.Handoff() {
    val id = route.id
    when (route.page) {
        Page.PLAN -> {
            val plan = record.obj("pending")
            val job = record.obj("job")
            if (plan.has("result")) PlanSummary(plan)
            if (job.int("version") != route.version || job.str("asset_id") != route.context) {
                Alert("The saved plan or unit changed. Review your draft before starting a new plan.")
                Copy(joined(field("summary"),field("next_action"),field("update_by")))
                return
            }
            val selected = field("result").ifEmpty { plan.str("result") }
            val owner = field("owner_id").ifEmpty { plan.str("owner_id").ifEmpty { job.str("assigned_to") } }
            Heading("Why is this open?")
            Options(outcomes,selected) { set("result",it) }
            if (plan.has("result")) Action("Use saved plan",false) {
                for (name in listOf("result","summary","next_action","update_by","owner_id")) set(name,plan.str(name))
            }
            Input("summary","Customer summary","What happened today?",3)
            Input("next_action","Next step","What needs to happen?",2)
            Copy("Who owns the next step?",Ink,16,true)
            Options(record.rows("owners").map { it.id to it.str("name") },owner) { set("owner_id",it) }
            Input("update_by","Update customer by","YYYY-MM-DD")
            Copy("Dates follow ${zone.id}. Saving a follow-up keeps the job open.")
            Action("Save follow-up") { perform {
                if (selected.isEmpty() || record.rows("owners").none { it.id == owner }) throw ServiceError(0,"Select a reason and active owner.")
                val date = runCatching { LocalDate.parse(field("update_by")) }.getOrNull()
                if (date == null || date.isBefore(LocalDate.now(zone))) throw ServiceError(0,"Enter today or a later date as YYYY-MM-DD.")
                val body = obj("result" to selected,"owner_id" to owner,"summary" to required("summary","a customer summary"),
                    "next_action" to required("next_action","the next step"),"update_by" to date.toString())
                val receipt = workspace.request(route.path,"POST",body,stableId(body.toString()),route.version)
                if (receipt.id != id) throw ServiceError(0,"Couldn’t verify the follow-up.")
                workspace.saveDraft(route.draft,null)
                clearForm()
                open(Route(Page.JOB,id))
            } }
        }
        Page.HELP -> {
            if (record.flag("saved")) {
                Heading("Saved replies")
                Copy("These replies may be out of date. Reconnect to check requests or send a question.")
                if (field("question").isNotBlank()) {
                    Kicker("Unsent draft")
                    Copy(field("question"),Ink)
                }
            } else Copy("This goes to an in-app inbox. For urgent help, use your company’s direct contact procedure.")
            if (record.flag("active")) {
                Heading("Choose a lead")
                val recipients = record.rows("recipients").filter { it.id != user.id }
                if (recipients.isEmpty()) Copy("No available lead. Contact your office.")
                Options(recipients.map { it.id to it.str("name") },field("recipient")) { set("recipient",it) }
                Input("question","Question","What did you check and what’s unclear?",4)
                Copy("Saved drafts stay on this phone until you send them.")
                Action("Send question", enabled = recipients.isNotEmpty()) { perform {
                    val person = required("recipient","a recipient")
                    val text = required("question","your question")
                    if (recipients.none { it.id == person }) throw ServiceError(0,"Choose an available lead.")
                    val key = stableId(person + text)
                    val receipt = workspace.request(route.path,"POST",obj("id" to key,"recipient_id" to person,"question" to text))
                    if (!sentQuestion(receipt,key,id,user.id,person,text)) throw ServiceError(0,"Couldn’t verify the request.")
                    workspace.saveDraft(route.draft,null)
                    clearForm()
                    load()
                } }
            }
            record.rows("requests").filter { it.str("session_id") == id && it.str("requested_by") == user.id }.forEach { row ->
                Message(row)
                if (row.str("status") in listOf("sent","acknowledged")) Confirm("Cancel request","Withdraw this question?",true) {
                    perform { workspace.request("${route.path}/${row.id}/cancel","POST",obj()); load() }
                }
            }
        }
        Page.INBOX -> {
            if (record.rows("items").isEmpty()) Copy("No waiting questions.")
            record.rows("items").filter { it.str("recipient_id") == user.id }.forEach { row ->
                Link(row.str("requester_name"),Icons.Default.Email,joined(row.str("site"),row.str("question"))) { go(Page.REPLY,row.id) }
            }
            if (record.flag("more")) Action("More questions",false) { perform {
                val old = record.rows("items")
                val page = workspace.get("/help?offset=${old.size}",false)
                record = page.put("items",org.json.JSONArray(old + page.rows("items")))
            } }
        }
        Page.REPLY -> {
            val row = record
            if (row.str("recipient_id") != user.id) { Alert("This request is unavailable."); return }
            Message(row)
            Link("Visit evidence",Icons.Default.List) { go(Page.EVIDENCE,row.str("session_id"),row.str("job_id")) }
            if (row.str("status") !in listOf("sent","acknowledged") && field("reply").isNotBlank()) {
                Kicker("Unsent draft")
                Copy(field("reply"),Ink)
                ClipboardAction("Copy draft",field("reply"))
            }
            if (row.str("status") == "sent") Action("Acknowledge",false) { perform {
                workspace.request("${route.path}/respond","POST",obj("action" to "acknowledge"))
                load()
            } }
            if (row.str("status") in listOf("sent","acknowledged")) {
                Input("reply","Reply","Describe the next safe step.",4)
                Action("Send reply") { perform {
                    val text = required("reply","a reply")
                    val receipt = workspace.request("${route.path}/respond","POST",obj("action" to "reply","reply" to text))
                    if (!sentReply(receipt,id,user.id,text)) throw ServiceError(0,"Couldn’t verify this reply.")
                    workspace.saveDraft(route.draft,null)
                    clearForm()
                    open(Route(Page.INBOX))
                } }
            }
        }
        else -> Unit
    }
}
