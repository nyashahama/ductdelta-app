import SwiftUI

private func peopleChoices(_ people: [Record]) -> [(String, String)] {
    let names = Dictionary(grouping: people) { [$0.str("name"), $0.str("role")] }
    return people.map { person in
        let name = person.str("name")
        let role = person.str("role")
        let duplicate = (names[[name, role]]?.count ?? 0) > 1
        let title = role == "admin" ? "Administrator" : role == "lead" ? "Lead" : ""
        return (person.id, [name, title, duplicate ? String(person.id.suffix(6)) : ""].joinedNonEmpty())
    }
}

private func dateProblem(_ date: String, _ plan: Record, _ today: String) -> String? {
    if date < today { return "Choose today or a later date in company time." }
    if plan.flag("overdue") && date <= plan.str("update_by") {
        return "The office marked this update overdue. Choose a later date."
    }
    return nil
}

private func openQuestion(_ row: Record) -> Bool {
    ["sent", "acknowledged"].contains(row.str("status"))
}

private func sameQuestion(_ receipt: Record, _ row: Record) -> Bool {
    ["id", "session_id", "job_id", "requested_by", "recipient_id"].allSatisfy {
        !row.str($0).isEmpty && receipt.str($0) == row.str($0)
    }
}

extension FieldScreen {
    func planSummary(_ state: Record) -> some View {
        let plan = state.obj("pending")
        let date = plan.str("update_by")
        let asset = route.page == .plan ? route.context : data.str("asset_id")
        let result = outcomes.first { $0.0 == plan.str("result") }?.1 ?? ""
        return panel(.sky) {
            kicker("Saved follow-up")
            copy([plan.str("owner_name"), "Update by " + date].joinedNonEmpty(), .ink, 16, true)
            if plan.flag("overdue") || date < m.companyDay() { warning("Customer update overdue") }
            if !plan.flag("owner_active") { warning("Choose a new owner.") }
            if !workspace.offline, !state.flag("blocked"), assignedWork(state.obj("job"), m.user.id),
                let verified = customerPlanText(state, route.id, asset, m.companyDay())
            {
                heading("Customer update", 20)
                if m.copyResult?.selectUpdate == true {
                    copy(verified, .ink).textSelection(.enabled)
                } else {
                    copy(verified, .ink)
                }
                copy("Review before sharing. Copying sends nothing.", .muted, 15)
                action("Copy customer update", primary: false, symbol: "doc.on.doc") {
                    m.recheckPlan(state) { text in copyLocally(text) }
                }
                if let message = m.copyResult?.message(for: .followUp) { copy(message, .ink, 16, true) }
            } else {
                heading(result, 20)
                copy(plan.str("summary"), .ink)
                copy("Next step: " + plan.str("next_action"))
            }
        }
    }

    func message(_ row: Record) -> some View {
        panel {
            kicker(["Sent", m.format(row.str("requested_at")), m.zone.identifier].joinedNonEmpty())
            copy(
                [row.str("reference"), row.str("site"), row.str("equipment"), row.str("serial")].joinedNonEmpty(),
                .muted, 15)
            copy(row.str("requester_name") + " → " + row.str("recipient_name"), .ink, 16, true)
            copy(row.str("question"), .ink, 18).textSelection(.enabled)
            if !row.str("acknowledged_at").isEmpty && row.str("acknowledged_at") != row.str("answered_at") {
                copy("Acknowledged · " + m.format(row.str("acknowledged_at")), .muted, 15)
            }
            if row.str("status") == "cancelled" {
                copy(["Cancelled", m.format(row.str("cancelled_at"))].joinedNonEmpty())
            } else if row.str("status") == "ended" {
                copy("Visit ended without a reply.")
            } else if row.str("status") == "answered" && !row.str("reply").isEmpty {
                kicker("Reply from " + row.str("recipient_name") + " · " + m.format(row.str("answered_at")))
                copy(row.str("reply"), .ink, 17, true).textSelection(.enabled)
            } else if route.page == .help && openQuestion(row) {
                if !row.flag("recipient_active") {
                    warning("This person is unavailable. Cancel the request to choose another lead.")
                } else {
                    copy(row.str("status") == "sent" ? "Waiting for acknowledgement." : "Waiting for a reply.")
                }
            }
        }
    }

    func stableId(_ fingerprint: String) throws -> String {
        if field("_fingerprint") != fingerprint || field("_key").isEmpty {
            set("_key", uuid7())
            set("_fingerprint", fingerprint)
        }
        guard m.flush() else { throw ServiceError("Save your draft before sending.") }
        return field("_key")
    }

    @ViewBuilder var handoff: some View {
        switch route.page {
        case .plan: followUp
        case .help: askLead
        case .inbox where workspace.offline: warning("Reconnect to check your inbox.")
        case .inbox:
            let items = data.rows("items").filter { $0.str("recipient_id") == m.user.id && openQuestion($0) }
            if items.isEmpty {
                copy("No waiting questions.")
            } else {
                copy("Oldest first. Open a question to review it before acknowledging.")
            }
            ForEach(items, id: \.id) { row in
                let status = row.str("status") == "sent" ? "New" : "Acknowledged"
                let time = [status, m.format(row.str("requested_at")), m.zone.identifier].joinedNonEmpty()
                let unit = [row.str("reference"), row.str("site"), row.str("equipment"), row.str("serial")]
                    .joinedNonEmpty()
                link(row.str("requester_name"), "envelope", [time, unit, row.str("question")].joinedNonEmpty("\n"))
                { m.go(.reply, row.id) }
            }
            if data.flag("more") {
                action("More questions", primary: false) {
                    m.perform {
                        let old = data.rows("items")
                        let page = try await workspace.get("/help?offset=\(old.count)", save: false)
                        m.record = page.adding(["items": old + page.rows("items")])
                    }
                }
            }
        case .reply: reply
        default: EmptyView()
        }
    }

    var discardDraft: some View {
        Confirm("Discard draft", "Remove your unsent edits from this phone?", danger: true) {
            m.perform {
                try workspace.saveDraft(route.draft, fields: nil)
                m.clearForm()
            }
        }
    }

    @ViewBuilder func unsentMessage(_ key: String) -> some View {
        if !field(key).isEmpty || (key == "question" && !field("recipient").isEmpty) {
            panel {
                kicker("Unsent draft")
                copy("You can’t send this draft now.")
                if !field(key).isEmpty {
                    copy(field(key), .ink).textSelection(.enabled)
                    CopyButton("Copy draft", field(key))
                }
                discardDraft
            }
        }
    }

    @ViewBuilder var followUp: some View {
        let plan = data.obj("pending")
        let job = data.obj("job")
        let current = workspace.planRoute(job, route.id)
        let blocked = current == nil || route.version <= 0 || data.flag("blocked")
        let stale = blocked || current != route
        let offline = data.flag("offline")
        let draft = m.reviewDraft
        if !job.str("external_ref").isEmpty { kicker(job.str("external_ref")) }
        if !blocked && !plan.isEmpty && (!m.editingPlan || stale) { planSummary(data) }
        if offline {
            warning("The office plan and owners are unavailable. Save a draft and reconnect to review it.")
        }
        if blocked {
            warning("Check the assignment, job status and unsent changes before editing.")
        } else if stale {
            warning("The job or unit changed. Review the current work order before starting another plan.")
        }
        if draft && (stale || (!m.editingPlan && !offline)) {
            panel {
                kicker("Unsent draft")
                heading(outcomes.first { $0.0 == field("result") }?.1 ?? "No result chosen", 20)
                let person = peopleChoices(data.rows("owners")).first { $0.0 == field("owner_id") }
                copy(
                    person.map { "Owner · " + $0.1 }
                        ?? (field("owner_id").isEmpty ? "No owner chosen" : "Owner unavailable"))
                copy(field("update_by").isEmpty ? "No update date chosen" : "Update by " + field("update_by"))
                kicker("Work done and current service")
                copy(field("summary").fallback("No summary yet"), .ink).textSelection(.enabled)
                kicker("Next step")
                copy(field("next_action").fallback("No next step yet"), .ink).textSelection(.enabled)
                discardDraft
            }
        }
        if !stale {
            if !offline && !m.editingPlan && (draft || !plan.isEmpty) {
                if draft { action("Continue draft") { m.editingPlan = true } }
                if !plan.isEmpty && !draft {
                    action("Edit follow-up") {
                        for key in planFields { set(key, plan.str(key)) }
                        m.editingPlan = true
                    }
                }
            } else {
                planForm(job, offline)
            }
        }
    }

    @ViewBuilder func planForm(_ job: Record, _ offline: Bool) -> some View {
        let selected = field("result")
        let owner = field("owner_id").fallback(offline || m.reviewDraft ? "" : job.str("assigned_to"))
        heading("Why is this open?")
        options(outcomes, selected) {
            m.editingPlan = true
            set("result", $0)
        }
        input("summary", "Customer summary", "What did you do? Is service restored?", lines: 3)
        input("next_action", "Next step", "What needs to happen?", lines: 2)
        if !offline {
            copy("Who owns the next step?", .ink, 16, true)
            options(peopleChoices(data.rows("owners")), owner) { set("owner_id", $0) }
            if !data.rows("owners").contains(where: { $0.id == owner }) {
                warning("Choose an active owner before saving.")
            }
        }
        input("update_by", "Update customer by", "YYYY-MM-DD")
        if let date = planDate(field("update_by")),
            let problem = dateProblem(date, data.obj("pending"), m.companyDay())
        {
            warning(problem)
        }
        options([(m.companyDay(), "Today"), (m.companyDay(1), "Tomorrow")], field("update_by")) {
            set("update_by", $0)
        }
        copy(
            "Use eight digits, year first. Dates follow \(m.zone.identifier). Saving a follow-up keeps the job open."
        )
        if offline {
            action("Save draft") { if m.flush() { m.back() } }
        } else {
            action("Save follow-up") { m.perform { try await savePlan(selected, owner) } }
        }
    }

    func savePlan(_ selected: String, _ owner: String) async throws {
        guard !data.flag("offline"), !data.flag("blocked"), workspace.planRoute(data.obj("job"), route.id) == route
        else {
            throw ServiceError("Review the current work order before saving this follow-up.")
        }
        guard outcomes.contains(where: { $0.0 == selected }),
            data.rows("owners").contains(where: { $0.id == owner })
        else {
            throw ServiceError("Select a reason and active owner.")
        }
        guard let date = planDate(field("update_by")) else {
            throw ServiceError("Enter today or a later date as YYYY-MM-DD.")
        }
        if let problem = dateProblem(date, data.obj("pending"), m.companyDay()) { throw ServiceError(problem) }
        let summary = try m.required("summary", "a customer summary")
        let next = try m.required("next_action", "the next step")
        guard summary.unicodeScalars.count <= 1000, next.unicodeScalars.count <= 500 else {
            throw ServiceError("Use up to 1,000 characters for the summary and 500 for the next step.")
        }
        if field("owner_id").isEmpty { set("owner_id", owner) }
        let body: Record = [
            "result": selected, "owner_id": owner, "summary": summary, "next_action": next, "update_by": date,
        ]
        let key = try stableId(
            JSONSerialization.data(withJSONObject: body, options: .sortedKeys).base64EncodedString())
        try await workspace.submitPlan(route, body, key)
        m.clearForm()
        try await m.open(Route(.job, route.id))
    }

    // A follow-up read can fail even after a confirmed send or cancellation.
    private func showReceipt(_ receipt: Record, _ notice: String) {
        let older = data.rows("requests").filter { $0.id != receipt.id }
        m.record = data.adding(["requests": [receipt] + older])
        m.notice = notice
    }

    @ViewBuilder var askLead: some View {
        let saved = data.flag("saved") || workspace.offline
        let requests = data.rows("requests").filter {
            $0.str("session_id") == route.id && $0.str("requested_by") == m.user.id
                && (!saved || ($0.str("status") == "answered" && !$0.str("reply").isEmpty))
        }
        let waiting = requests.contains(where: openQuestion)
        if saved {
            heading("Saved replies")
            copy(requests.isEmpty ? "No replies saved on this phone." : "These replies may be out of date.")
        }
        if let latest = requests.first {
            message(latest)
            if !saved && openQuestion(latest) {
                Confirm(
                    "Cancel request",
                    "Remove this question from \(latest.str("recipient_name"))’s inbox? The visit keeps a record.",
                    danger: true
                ) {
                    m.perform {
                        let receipt = try await workspace.request(
                            route.path + "/" + latest.id + "/cancel", method: "POST", body: [:])
                        guard sameQuestion(receipt, latest), receipt.str("status") == "cancelled" else {
                            throw ServiceError("Couldn’t verify the cancellation. Refresh to check the request.")
                        }
                        showReceipt(receipt, "Request cancelled.")
                        try await m.load()
                    }
                }.id(latest.id)
            }
        }
        if saved || data.flag("active") {
            copy("This goes to an in-app inbox. For urgent help, use your company’s direct contact procedure.")
        } else {
            copy("This visit has ended. New questions are closed.")
        }
        if saved || (data.flag("active") && !waiting) { questionForm(saved) } else { unsentMessage("question") }
        if requests.count > 1 {
            heading("Earlier requests", 20)
            ForEach(requests.dropFirst(), id: \.id) { row in message(row) }
        }
    }

    @ViewBuilder func questionForm(_ saved: Bool) -> some View {
        let recipients = peopleChoices(
            data.rows("recipients").filter {
                !$0.id.isEmpty && $0.id != m.user.id && ["lead", "admin"].contains($0.str("role"))
                    && !$0.str("name").trimmed.isEmpty
            })
        let selected = recipients.first { $0.0 == field("recipient") }
        if saved {
            heading("Draft a question")
            copy("Reconnect to check requests, choose a lead and send. Reconnecting won’t send your draft.")
        } else {
            heading("Choose a lead")
            if recipients.isEmpty {
                warning("No available lead. Contact your office.")
            } else {
                copy("Your lead can see synced readings, notes and photos from this visit.")
                options(recipients, field("recipient")) { set("recipient", $0) }
                if selected == nil && !field("recipient").isEmpty {
                    warning("Your recipient is unavailable. Choose another lead.")
                }
            }
        }
        input("question", "Question", "What did you check and what’s unclear?", lines: 4)
        let question = field("question")
        let tooLong = question.unicodeScalars.count > 1000
        if tooLong { warning("Use up to 1,000 characters for your question.") }
        if saved {
            action("Save draft", enabled: !question.isEmpty) { if m.flush() { m.back() } }
        } else {
            if let selected { copy("Send to " + selected.1, .ink, 16, true) }
            action("Send question", enabled: selected != nil && !question.isEmpty && !tooLong) {
                m.perform {
                    guard let selected, field("recipient") == selected.0, field("question") == question else {
                        throw ServiceError("Review the question and recipient before sending.")
                    }
                    let person = selected.0
                    let key = try stableId(person + question)
                    let receipt = try await workspace.request(
                        route.path, method: "POST",
                        body: ["id": key, "recipient_id": person, "question": question])
                    guard sentQuestion(receipt, key, route.id, m.user.id, person, question) else {
                        throw ServiceError("Couldn’t verify the request.")
                    }
                    showReceipt(receipt, "Question sent to " + selected.1)
                    try workspace.saveDraft(route.draft, fields: nil)
                    m.clearForm()
                    try await m.load()
                }
            }
        }
        if !question.isEmpty || !field("recipient").isEmpty { discardDraft }
    }

    @ViewBuilder var reply: some View {
        let row = data
        if row.id != route.id || row.str("recipient_id") != m.user.id || row.str("session_id").isEmpty
            || row.str("job_id").isEmpty
        {
            warning("This request is unavailable.")
        } else if workspace.offline {
            warning("Reconnect to check this question before replying.")
            unsentMessage("reply")
        } else {
            message(row)
            link("Visit evidence", "list.bullet", "Review synced readings, notes and photos.") {
                m.go(.evidence, row.str("session_id"), row.str("job_id"))
            }
            if row.str("status") == "sent" {
                action("Acknowledge", primary: false) {
                    m.perform {
                        let receipt = try await workspace.request(
                            route.path + "/respond", method: "POST", body: ["action": "acknowledge"])
                        guard sameQuestion(receipt, row), !receipt.str("acknowledged_at").isEmpty else {
                            throw ServiceError("Couldn’t verify acknowledgement. Refresh to check the request.")
                        }
                        try await m.load()
                    }
                }
            }
            if openQuestion(row) {
                copy(
                    "Reply to " + row.str("requester_name")
                        + " in DuctDelta. Your reply stays separate from the service report.")
                input("reply", "Reply", "Describe the next safe step.", lines: 4)
                let tooLong = field("reply").unicodeScalars.count > 2000
                if tooLong { warning("Use up to 2,000 characters for your reply.") }
                action("Send reply", enabled: !field("reply").isEmpty && !tooLong) {
                    m.perform {
                        let text = try m.required("reply", "a reply")
                        guard m.flush() else { throw ServiceError("Save your draft before sending.") }
                        let receipt = try await workspace.request(
                            route.path + "/respond", method: "POST", body: ["action": "reply", "reply": text])
                        guard sameQuestion(receipt, row), sentReply(receipt, route.id, m.user.id, text) else {
                            throw ServiceError("Couldn’t verify this reply.")
                        }
                        try workspace.saveDraft(route.draft, fields: nil)
                        m.clearForm()
                        try await m.open(Route(.inbox))
                        m.notice = "Reply sent to " + row.str("requester_name")
                    }
                }
                if !field("reply").isEmpty { discardDraft }
            } else {
                unsentMessage("reply")
            }
        }
    }
}
