import SwiftUI

// Offer manual selection only after a verified clipboard write failed for this message.
@ViewBuilder func handoffText(_ text: String, _ target: CopyTarget, _ feedback: CopyFeedback?) -> some View {
    if feedback?.allowsSelection(in: target) == true {
        copy(text, .ink).textSelection(.enabled)
    } else {
        copy(text, .ink)
    }
}

struct PlanCalendarButton: View {
    @Binding var value: String
    let calendar: () -> PlanCalendar?
    @State private var showing = false
    @State private var selection = Date()
    @State private var minimum = Date()

    var body: some View {
        Button {
            guard let dates = calendar() else { return }
            dismissKeyboard()
            minimum = dates.minimum
            selection = dates.selection
            showing = true
        } label: {
            toolbarIcon("calendar")
        }
        .accessibilityLabel(PlanStrings.calendar)
        .sheet(isPresented: $showing) {
            ScrollView {
                VStack(spacing: 16) {
                    heading(PlanStrings.date)
                    DatePicker(
                        PlanStrings.date, selection: $selection, in: minimum..., displayedComponents: .date
                    )
                    .datePickerStyle(.graphical)
                    .environment(\.calendar, Calendar(identifier: .gregorian))
                    .environment(\.timeZone, .gmt)
                    .tint(Color.cobalt)
                    action(CommonStrings.done) {
                        value = PlanCalendar.text(selection)
                        showing = false
                    }
                    action(CommonStrings.cancel, primary: false) { showing = false }
                }.padding(20)
            }.presentationDragIndicator(.visible)
        }
    }
}

private func peopleChoices(_ people: [Record]) -> [(String, String)] {
    let names = Dictionary(grouping: people) { [$0.str("name"), $0.str("role")] }
    return people.map { person in
        let name = person.str("name")
        let role = person.str("role")
        let duplicate = (names[[name, role]]?.count ?? 0) > 1
        let title = role == "admin" ? AccountStrings.admin : role == "lead" ? AccountStrings.lead : ""
        return (person.id, [name, title, duplicate ? String(person.id.suffix(6)) : ""].joinedNonEmpty())
    }
}

private func dateProblem(_ date: String, _ plan: Record, _ today: String) -> String? {
    if date < today { return PlanStrings.chooseDate }
    if plan.flag("overdue") && date <= plan.str("update_by") {
        return PlanStrings.pastDue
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
        let today = m.companyDay()
        let asset = route.page == .plan ? route.context : data.str("asset_id")
        let result = outcomes.first { $0.0 == plan.str("result") }?.1 ?? ""
        return panel(.sky) {
            kicker(PlanStrings.saved)
            copy([plan.str("owner_name"), PlanStrings.updateBy(date)].joinedNonEmpty(), .ink, 16, true)
            if let problem = savedDateWarning(plan, today) { warning(problem) }
            if !plan.flag("owner_active") { warning(PlanStrings.chooseOwner) }
            if !workspace.offline, !state.flag("blocked"), assignedWork(state.obj("job"), m.user.id),
                let verified = customerPlanText(state, route.id, asset, today)
            {
                heading(PlanStrings.customerUpdate, 20)
                handoffText(verified, .followUp, m.copyResult)
                copy(PlanStrings.reviewSharing, .muted, 15)
                action(PlanStrings.copy, symbol: "doc.on.doc") {
                    m.recheckPlan(state) { text in copyLocally(text) }
                }
                if let message = m.copyResult?.message(for: .followUp) { copy(message, .onSecondary, 16, true) }
            } else {
                heading(result, 20)
                copy(plan.str("summary"), .ink)
                copy(PlanStrings.next(plan.str("next_action")))
            }
        }
    }

    func message(_ row: Record) -> some View {
        panel {
            let sent = row.str("requested_at")
            kicker([LeadStrings.sent, leadTime(sent, m.zone)].joinedNonEmpty())
            copy(
                [row.str("reference"), row.str("site"), row.str("equipment"), row.str("serial")].joinedNonEmpty(),
                .muted, 15)
            copy(row.str("requester_name") + " → " + row.str("recipient_name"), .ink, 16, true)
            copy(row.str("question"), .ink, 18).textSelection(.enabled)
            if !row.str("acknowledged_at").isEmpty && row.str("acknowledged_at") != row.str("answered_at") {
                let time = leadTime(row.str("acknowledged_at"), m.zone, sent: sent)
                copy(LeadStrings.acknowledgedAt(time), .muted, 15)
            }
            if row.str("status") == "cancelled" {
                let time = leadTime(row.str("cancelled_at"), m.zone, sent: sent)
                copy([LeadStrings.cancelled, time].joinedNonEmpty())
            } else if row.str("status") == "ended" {
                copy(LeadStrings.ended)
            } else if row.str("status") == "answered" && !row.str("reply").isEmpty {
                let time = leadTime(row.str("answered_at"), m.zone, sent: sent)
                Divider().accessibilityHidden(true)
                kicker(LeadStrings.replyFrom(row.str("recipient_name"), time))
                copy(row.str("reply"), .ink, 17, true).textSelection(.enabled)
            } else if route.page == .help && openQuestion(row) {
                if !row.flag("recipient_active") {
                    warning(LeadStrings.unavailable)
                } else {
                    copy(row.str("status") == "sent" ? LeadStrings.waitingAck : LeadStrings.waitingReply)
                }
            }
        }
    }

    func stableId(_ fingerprint: String) throws -> String {
        if field("_fingerprint") != fingerprint || field("_key").isEmpty {
            set("_key", uuid7())
            set("_fingerprint", fingerprint)
        }
        guard m.flush() else { throw ServiceError(LeadStrings.saveDraft) }
        return field("_key")
    }

    @ViewBuilder var handoff: some View {
        switch route.page {
        case .plan: followUp
        case .help: askLead
        case .inbox where workspace.offline: warning(LeadStrings.reconnect)
        case .inbox:
            let items = data.rows("items").filter { $0.str("recipient_id") == m.user.id && openQuestion($0) }
            if items.isEmpty {
                copy(LeadStrings.empty)
            } else {
                copy(LeadStrings.oldestFirst)
            }
            ForEach(items, id: \.id) { row in
                let status = row.str("status") == "sent" ? LeadStrings.newQuestion : LeadStrings.acknowledged
                let time = [status, leadTime(row.str("requested_at"), m.zone)].joinedNonEmpty()
                let unit = [row.str("reference"), row.str("site"), row.str("equipment"), row.str("serial")]
                    .joinedNonEmpty()
                link(row.str("requester_name"), "envelope", [time, unit, row.str("question")].joinedNonEmpty("\n"))
                { m.go(.reply, row.id) }
            }
            if data.flag("more") {
                action(LeadStrings.more, primary: false) {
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
        Confirm(DraftStrings.discard, DraftStrings.removeEdits, danger: true) {
            m.perform {
                try workspace.saveDraft(route.draft, fields: nil)
                m.clearForm()
            }
        }
    }

    @ViewBuilder func unsentMessage(_ key: String) -> some View {
        if !field(key).isEmpty || (key == "question" && !field("recipient").isEmpty) {
            panel {
                kicker(DraftStrings.unsentDraft)
                copy(DraftStrings.unavailable)
                if !field(key).isEmpty {
                    copy(field(key), .ink).textSelection(.enabled)
                    CopyButton(DraftStrings.copy, field(key))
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
            warning(PlanStrings.offline)
        }
        if blocked {
            warning(PlanStrings.checkAssignment)
        } else if stale {
            warning(PlanStrings.jobChanged)
        }
        if draft && (stale || (!m.editingPlan && !offline)) {
            panel {
                kicker(DraftStrings.unsentDraft)
                heading(outcomes.first { $0.0 == field("result") }?.1 ?? PlanStrings.noResult, 20)
                let person = peopleChoices(data.rows("owners")).first { $0.0 == field("owner_id") }
                copy(
                    person.map { PlanStrings.owner($0.1) }
                        ?? (field("owner_id").isEmpty ? PlanStrings.noOwner : PlanStrings.ownerUnavailable))
                copy(field("update_by").isEmpty ? PlanStrings.noDate : PlanStrings.updateBy(field("update_by")))
                kicker(PlanStrings.service)
                copy(field("summary").fallback(PlanStrings.noSummary), .ink).textSelection(.enabled)
                kicker(PlanStrings.nextStep)
                copy(field("next_action").fallback(PlanStrings.noNextStep), .ink).textSelection(.enabled)
                discardDraft
            }
        }
        if !stale {
            if !offline && !m.editingPlan && (draft || !plan.isEmpty) {
                if draft { action(PlanStrings.resume) { m.editingPlan = true } }
                if !plan.isEmpty && !draft {
                    action(PlanStrings.edit) {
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
        heading(PlanStrings.reason)
        options(outcomes, selected) {
            m.editingPlan = true
            set("result", $0)
        }
        input("summary", PlanStrings.summary, PlanStrings.summaryHint, lines: 3)
        input("next_action", PlanStrings.nextStep, PlanStrings.nextStepHint, lines: 2)
        if !offline {
            copy(PlanStrings.ownerHint, .ink, 16, true)
            options(peopleChoices(data.rows("owners")), owner) { set("owner_id", $0) }
            if !data.rows("owners").contains(where: { $0.id == owner }) {
                warning(PlanStrings.chooseActiveOwner)
            }
        }
        input("update_by", PlanStrings.date, PlanStrings.dateHint)
        if let date = planDate(field("update_by")),
            let problem = dateProblem(date, data.obj("pending"), m.companyDay())
        {
            warning(problem)
        }
        options(
            [(m.companyDay(), PlanStrings.today), (m.companyDay(1), PlanStrings.tomorrow)],
            planDate(field("update_by")) ?? ""
        ) {
            dismissKeyboard()
            set("update_by", $0)
        }
        copy(
            PlanStrings.dateHelp(m.zone.identifier)
        )
        if offline {
            action(PlanStrings.saveDraft) { if m.flush() { m.back() } }
        } else {
            action(PlanStrings.save) { m.perform { try await savePlan(selected, owner) } }
        }
    }

    func savePlan(_ selected: String, _ owner: String) async throws {
        guard !data.flag("offline"), !data.flag("blocked"), workspace.planRoute(data.obj("job"), route.id) == route
        else {
            throw ServiceError(PlanStrings.checkJob)
        }
        guard outcomes.contains(where: { $0.0 == selected }),
            data.rows("owners").contains(where: { $0.id == owner })
        else {
            throw ServiceError(PlanStrings.selectOwner)
        }
        guard let date = planDate(field("update_by")) else {
            throw ServiceError(PlanStrings.invalidDate)
        }
        if let problem = dateProblem(date, data.obj("pending"), m.companyDay()) { throw ServiceError(problem) }
        let summary = try m.required("summary", PlanStrings.requiredSummary)
        let next = try m.required("next_action", PlanStrings.requiredNextStep)
        guard summary.unicodeScalars.count <= 1000, next.unicodeScalars.count <= 500 else {
            throw ServiceError(PlanStrings.tooLong)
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
            heading(LeadStrings.savedReplies)
            copy(requests.isEmpty ? LeadStrings.emptyReplies : LeadStrings.staleReplies)
        }
        if let latest = requests.first {
            message(latest)
            if !saved && openQuestion(latest) {
                Confirm(
                    LeadStrings.cancel,
                    LeadStrings.cancelQuestion(latest.str("recipient_name")),
                    danger: true, primary: false
                ) {
                    m.perform {
                        let receipt = try await workspace.request(
                            route.path + "/" + latest.id + "/cancel", method: "POST", body: [:])
                        guard sameQuestion(receipt, latest), receipt.str("status") == "cancelled" else {
                            throw ServiceError(LeadStrings.unconfirmedCancellation)
                        }
                        showReceipt(receipt, LeadStrings.cancelledNotice)
                        try await m.load()
                    }
                }.id(latest.id)
            }
        }
        if saved || data.flag("active") {
            copy(LeadStrings.urgent)
        } else {
            copy(LeadStrings.closed)
        }
        if saved || (data.flag("active") && !waiting) { questionForm(saved) } else { unsentMessage("question") }
        if requests.count > 1 {
            heading(LeadStrings.earlier, 20)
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
            heading(LeadStrings.draftQuestion)
            copy(LeadStrings.reconnectToSend)
        } else {
            heading(LeadStrings.chooseLead)
            if recipients.isEmpty {
                warning(LeadStrings.noLead)
            } else {
                copy(LeadStrings.sharedData)
                options(recipients, field("recipient")) { set("recipient", $0) }
                if selected == nil && !field("recipient").isEmpty {
                    warning(LeadStrings.unavailableRecipient)
                }
            }
        }
        input("question", LeadStrings.question, LeadStrings.questionHint, lines: 4)
        let question = field("question")
        let tooLong = question.unicodeScalars.count > 1000
        if tooLong { warning(LeadStrings.questionLength) }
        if saved {
            action(PlanStrings.saveDraft, enabled: !question.isEmpty) { if m.flush() { m.back() } }
        } else {
            if let selected { copy(LeadStrings.sendTo(selected.1), .ink, 16, true) }
            action(LeadStrings.sendQuestion, enabled: selected != nil && !question.isEmpty && !tooLong) {
                m.perform {
                    guard let selected, field("recipient") == selected.0, field("question") == question else {
                        throw ServiceError(LeadStrings.reviewQuestion)
                    }
                    let person = selected.0
                    let key = try stableId(person + question)
                    let receipt = try await workspace.request(
                        route.path, method: "POST",
                        body: ["id": key, "recipient_id": person, "question": question])
                    guard sentQuestion(receipt, key, route.id, m.user.id, person, question) else {
                        throw ServiceError(LeadStrings.unconfirmedQuestion)
                    }
                    showReceipt(receipt, LeadStrings.questionSent(selected.1))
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
            warning(LeadStrings.missingRequest)
        } else if workspace.offline {
            warning(LeadStrings.reconnectToReply)
            unsentMessage("reply")
        } else {
            message(row)
            link(Page.evidence.title, "list.bullet", LeadStrings.reviewEvidence) {
                m.go(.evidence, row.str("session_id"), row.str("job_id"))
            }
            if row.str("status") == "sent" {
                action(LeadStrings.acknowledge, primary: false) {
                    m.perform {
                        let receipt = try await workspace.request(
                            route.path + "/respond", method: "POST", body: ["action": "acknowledge"])
                        guard sameQuestion(receipt, row), !receipt.str("acknowledged_at").isEmpty else {
                            throw ServiceError(LeadStrings.unconfirmedAck)
                        }
                        try await m.load()
                    }
                }
            }
            if openQuestion(row) {
                copy(
                    LeadStrings.replyTo(row.str("requester_name")))
                input("reply", LeadStrings.reply, LeadStrings.replyHint, lines: 4)
                let tooLong = field("reply").unicodeScalars.count > 2000
                if tooLong { warning(LeadStrings.replyLength) }
                action(LeadStrings.sendReply, enabled: !field("reply").isEmpty && !tooLong) {
                    m.perform {
                        let text = try m.required("reply", LeadStrings.requiredReply)
                        guard m.flush() else { throw ServiceError(LeadStrings.saveDraft) }
                        let receipt = try await workspace.request(
                            route.path + "/respond", method: "POST", body: ["action": "reply", "reply": text])
                        guard sameQuestion(receipt, row), sentReply(receipt, route.id, m.user.id, text) else {
                            throw ServiceError(LeadStrings.unconfirmedReply)
                        }
                        try workspace.saveDraft(route.draft, fields: nil)
                        m.clearForm()
                        try await m.open(Route(.inbox))
                        m.notice = LeadStrings.replySent(row.str("requester_name"))
                    }
                }
                if !field("reply").isEmpty { discardDraft }
            } else {
                unsentMessage("reply")
            }
        }
    }
}
