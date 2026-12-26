import SwiftUI

private let outcomes = [("awaiting_part","Waiting for a part"),("awaiting_approval","Waiting for approval"),
    ("temporary","Temporary work"),("unable_to_verify","Unable to verify"),("needs_lead","Lead review needed")]

extension FieldScreen {
    func planSummary(_ plan:Record) -> some View {
        let date = plan.str("update_by")
        let result = outcomes.first { $0.0 == plan.str("result") }?.1 ?? ""
        return panel(.sky) {
            kicker("Saved follow-up")
            heading(result,20)
            copy(plan.str("summary"),.ink)
            copy("Next step: " + plan.str("next_action"))
            copy([plan.str("owner_name"),"Update by " + date].joinedNonEmpty(),.ink,16,true)
            if plan.flag("overdue") || date < m.format(Date(),"yyyy-MM-dd") { warning("Customer update overdue") }
            if !plan.flag("owner_active") { warning("Choose a new owner.") }
            CopyButton("Copy customer update","\(result). \(plan.str("summary"))\nNext step: \(plan.str("next_action"))\nWe’ll update you by \(date).")
        }
    }

    func message(_ row:Record) -> some View {
        panel {
            kicker([row.str("status").words,m.format(row.str("requested_at")),m.zone.identifier].joinedNonEmpty())
            copy([row.str("reference"),row.str("site"),row.str("equipment"),row.str("serial")].joinedNonEmpty(),.muted,15)
            copy(row.str("requester_name") + " → " + row.str("recipient_name"),.ink,16,true)
            copy(row.str("question"),.ink,18)
            if !row.str("reply").isEmpty {
                kicker("Reply · " + m.format(row.str("answered_at")))
                copy(row.str("reply"),.ink,17,true)
            }
        }
    }

    func stableId(_ fingerprint:String) throws -> String {
        if field("_fingerprint") != fingerprint || field("_key").isEmpty {
            set("_key",uuid7())
            set("_fingerprint",fingerprint)
        }
        guard m.flush() else { throw ServiceError("Save your draft before sending.") }
        return field("_key")
    }

    @ViewBuilder var handoff: some View {
        switch route.page {
        case .plan: followUp
        case .help: askLead
        case .inbox:
            if data.rows("items").isEmpty { copy("No waiting questions.") }
            ForEach(data.rows("items").filter { $0.str("recipient_id") == m.user.id },id:\.id) { row in
                link(row.str("requester_name"),"envelope",[row.str("site"),row.str("question")].joinedNonEmpty()) { m.go(.reply,row.id) }
            }
            if data.flag("more") {
                action("More questions",primary:false) {
                    m.perform {
                        let old = data.rows("items")
                        let page = try await workspace.get("/help?offset=\(old.count)",save:false)
                        m.record = page.adding(["items":old + page.rows("items")])
                    }
                }
            }
        case .reply: reply
        default: EmptyView()
        }
    }

    @ViewBuilder var followUp: some View {
        let plan = data.obj("pending"), job = data.obj("job")
        if plan["result"] != nil { planSummary(plan) }
        if job.int("version") != route.version || job.str("asset_id") != route.context {
            warning("The saved plan or unit changed. Review your draft before starting a new plan.")
            copy([field("summary"),field("next_action"),field("update_by")].joinedNonEmpty())
        } else {
            let selected = field("result").fallback(plan.str("result"))
            let owner = field("owner_id").fallback(plan.str("owner_id")).fallback(job.str("assigned_to"))
            heading("Why is this open?")
            options(outcomes,selected) { set("result",$0) }
            if plan["result"] != nil {
                action("Use saved plan",primary:false) {
                    for key in ["result","summary","next_action","update_by","owner_id"] { set(key,plan.str(key)) }
                }
            }
            input("summary","Customer summary","What happened today?",lines:3)
            input("next_action","Next step","What needs to happen?",lines:2)
            copy("Who owns the next step?",.ink,16,true)
            options(data.rows("owners").map { ($0.id,$0.str("name")) },owner) { set("owner_id",$0) }
            input("update_by","Update customer by","YYYY-MM-DD")
            copy("Dates follow \(m.zone.identifier). Saving a follow-up keeps the job open.")
            action("Save follow-up") { m.perform { try await savePlan(selected,owner) } }
        }
    }

    func savePlan(_ selected:String, _ owner:String) async throws {
        guard !selected.isEmpty, data.rows("owners").contains(where:{ $0.id == owner }) else {
            throw ServiceError("Select a reason and active owner.")
        }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier:"en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        formatter.timeZone = m.zone
        let text = field("update_by")
        guard let date = formatter.date(from:text), formatter.string(from:date) == text, text >= formatter.string(from:Date()) else {
            throw ServiceError("Enter today or a later date as YYYY-MM-DD.")
        }
        let body: Record = ["result":selected,"owner_id":owner,"summary":try m.required("summary","a customer summary"),
                            "next_action":try m.required("next_action","the next step"),"update_by":text]
        let key = try stableId(JSONSerialization.data(withJSONObject:body,options:.sortedKeys).base64EncodedString())
        let receipt = try await workspace.request(route.path,method:"POST",body:body,key:key,version:route.version)
        guard receipt.id == route.id else { throw ServiceError("Couldn’t verify the follow-up.") }
        try workspace.saveDraft(route.draft,fields:nil)
        m.clearForm()
        try await m.open(Route(.job,route.id))
    }

    @ViewBuilder var askLead: some View {
        if data.flag("saved") {
            heading("Saved replies")
            copy("These replies may be out of date. Reconnect to check requests or send a question.")
            if !field("question").isEmpty {
                kicker("Unsent draft")
                copy(field("question"),.ink)
            }
        } else { copy("This goes to an in-app inbox. For urgent help, use your company’s direct contact procedure.") }
        if data.flag("active") {
            let recipients = data.rows("recipients").filter { $0.id != m.user.id }
            heading("Choose a lead")
            if recipients.isEmpty { copy("No available lead. Contact your office.") }
            options(recipients.map { ($0.id,$0.str("name")) },field("recipient")) { set("recipient",$0) }
            input("question","Question","What did you check and what’s unclear?",lines:4)
            copy("Saved drafts stay on this phone until you send them.")
            action("Send question",enabled:!recipients.isEmpty) {
                m.perform {
                    let person = try m.required("recipient","a recipient")
                    let text = try m.required("question","your question")
                    guard recipients.contains(where:{ $0.id == person }) else { throw ServiceError("Choose an available lead.") }
                    let key = try stableId(person + text)
                    let receipt = try await workspace.request(route.path,method:"POST",
                        body:["id":key,"recipient_id":person,"question":text])
                    guard sentQuestion(receipt,key,route.id,m.user.id,person,text) else {
                        throw ServiceError("Couldn’t verify the request.")
                    }
                    try workspace.saveDraft(route.draft,fields:nil)
                    m.clearForm()
                    try await m.load()
                }
            }
        }
        let requests = data.rows("requests").filter { $0.str("session_id") == route.id && $0.str("requested_by") == m.user.id }
        ForEach(requests,id:\.id) { row in
            message(row)
            if ["sent","acknowledged"].contains(row.str("status")) {
                Confirm("Cancel request","Withdraw this question?",danger:true) {
                    m.perform {
                        try await workspace.request(route.path + "/" + row.id + "/cancel",method:"POST",body:[:])
                        try await m.load()
                    }
                }
            }
        }
    }

    @ViewBuilder var reply: some View {
        if data.str("recipient_id") != m.user.id { warning("This request is unavailable.") }
        else {
            message(data)
            link("Visit evidence","list.bullet") { m.go(.evidence,data.str("session_id"),data.str("job_id")) }
            if !["sent","acknowledged"].contains(data.str("status")) && !field("reply").isEmpty {
                kicker("Unsent draft")
                copy(field("reply"),.ink)
                CopyButton("Copy draft",field("reply"))
            }
            if data.str("status") == "sent" {
                action("Acknowledge",primary:false) { m.perform {
                    try await workspace.request(route.path + "/respond",method:"POST",body:["action":"acknowledge"])
                    try await m.load()
                } }
            }
            if ["sent","acknowledged"].contains(data.str("status")) {
                input("reply","Reply","Describe the next safe step.",lines:4)
                action("Send reply") { m.perform {
                    let text = try m.required("reply","a reply")
                    let receipt = try await workspace.request(route.path + "/respond",method:"POST",body:["action":"reply","reply":text])
                    guard sentReply(receipt,route.id,m.user.id,text) else { throw ServiceError("Couldn’t verify this reply.") }
                    try workspace.saveDraft(route.draft,fields:nil)
                    m.clearForm()
                    try await m.open(Route(.inbox))
                } }
            }
        }
    }
}
