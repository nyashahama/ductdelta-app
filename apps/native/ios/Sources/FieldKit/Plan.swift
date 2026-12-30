import Foundation

let outcomes = [
    ("awaiting_part", PlanStrings.part), ("awaiting_approval", PlanStrings.approval),
    ("temporary", PlanStrings.temporary), ("unable_to_verify", ReportStrings.unverified),
    ("needs_lead", PlanStrings.needsLead),
]

let planFields = ["result", "summary", "next_action", "update_by", "owner_id"]

func planDate(_ text: String) -> String? {
    let compact = text.count == 8 && text.allSatisfy { $0.isASCII && $0.isNumber }
    let date =
        compact
        ? [String(text.prefix(4)), String(text.dropFirst(4).prefix(2)), String(text.suffix(2))].joined(
            separator: "-") : text
    guard date.count == 10, !date.hasPrefix("0000-") else { return nil }
    let format = PlanCalendar.formatter()
    guard let parsed = format.date(from: date), format.string(from: parsed) == date else { return nil }
    return date
}

// These are calendar days, independent of the phone's time zone. The picker
// and the wire conversion both use GMT to represent the company's civil dates.
struct PlanCalendar {
    let minimum: Date
    let selection: Date

    fileprivate static func formatter() -> DateFormatter {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = .gmt
        format.dateFormat = "yyyy-MM-dd"
        return format
    }

    static func text(_ date: Date) -> String { formatter().string(from: date) }

    init?(_ draft: String, _ plan: Record, _ today: String) {
        let format = Self.formatter()
        guard var first = format.date(from: today) else { return nil }
        if plan.flag("overdue"), let due = planDate(plan.str("update_by")),
            let expired = format.date(from: due), expired >= first
        {
            first = expired.addingTimeInterval(86_400)
        }
        minimum = first
        let existing = planDate(draft).flatMap { format.date(from: $0) }
        selection = max(first, existing ?? first)
    }
}

// Only an explicit null means the visit is awaiting identification. A missing
// or malformed unit must never confirm a draft with an empty route context.
private func planUnit(_ job: Record) -> String? {
    let asset = job.str("asset_id")
    if job["asset_id"] is NSNull {
        return job["asset"] == nil || job["asset"] is NSNull ? "" : nil
    }
    guard validReportSession(asset), job.obj("asset").isEmpty || job.obj("asset").id == asset else { return nil }
    return asset
}

func planReceipt(_ job: Record, _ id: String, _ asset: String, _ version: Int) -> Bool {
    validReportSession(id) && job.id == id && planUnit(job) == asset && job.int("version") > version
}

func samePlan(_ lhs: Record, _ rhs: Record) -> Bool {
    let a = lhs.obj("job")
    let b = rhs.obj("job")
    let left = lhs.obj("pending")
    let right = rhs.obj("pending")
    return a.id == b.id && a.int("version") == b.int("version") && planUnit(a) == planUnit(b)
        && (planFields + ["owner_name", "job_id"]).allSatisfy { left.str($0) == right.str($0) }
        && left.flag("owner_active") == right.flag("owner_active") && left.bool("overdue") == right.bool("overdue")
}

func savedDateWarning(_ plan: Record, _ today: String) -> String? {
    let date = plan.str("update_by")
    guard planDate(date) == date else { return PlanStrings.unverifiedDate }
    if date < today || plan.flag("overdue") { return PlanStrings.overdue }
    return plan.bool("overdue") == false ? nil : PlanStrings.unverifiedDate
}

func customerPlanText(_ state: Record, _ id: String, _ asset: String, _ today: String) -> String? {
    let plan = state.obj("pending")
    guard !state.flag("offline"), !state.flag("blocked"), planReceipt(state.obj("job"), id, asset, 0),
        plan.str("job_id") == id,
        plan.flag("owner_active"), !plan.str("owner_name").trimmed.isEmpty,
        planFields.allSatisfy({ !plan.str($0).trimmed.isEmpty }),
        savedDateWarning(plan, today) == nil,
        let result = outcomes.first(where: { $0.0 == plan.str("result") })?.1
    else { return nil }
    return PlanStrings.customerMessage(result, plan.str("summary"), plan.str("next_action"), plan.str("update_by"))
}

extension Workspace {
    private func planAccess(_ row: Record) -> Bool {
        !row.flag("refused") && (row["tenant_id"] == nil || row.str("tenant_id") == profile.obj("tenant").id)
    }

    func planRoute(_ job: Record, _ id: String) -> Route? {
        let user = profile.obj("user")
        let assignee = job.obj("assignee")
        guard signedIn, !updateRequired, validSession(origin, profile), validReportSession(id), job.id == id,
            assignedWork(job, user.id), assignee.isEmpty || assignee.id == user.id && assignee.flag("active"),
            [profile, user, job, assignee, job.obj("asset")].allSatisfy(planAccess),
            job.str("pending_creation").isEmpty, !jobView(job, queue).flag("pending"),
            job.int("version") > 0, let unit = planUnit(job)
        else { return nil }
        return Route(.plan, id, unit, job.int("version"))
    }

    // Follow-up responses omit the session. Check the full work order again
    // at save time in case the visit was queued to end while the form was open.
    func planStillCurrent(_ route: Route, _ saved: Record) -> Bool {
        guard !saved.isEmpty else { return true }
        guard saved.id == route.id else { return false }
        if saved.int("version") >= route.version {
            return planRoute(saved, route.id) == route
        }
        // An older work order cannot override a fresh assignment. It can
        // still identify the visit that has an unsent close or end.
        let linked =
            saved.str("asset_id") == route.context
            && visitWritable(saved, saved.obj("session"), profile.obj("user").id, [])
        return !linked || !jobView(saved, queue).flag("pending")
    }

    func followUp(_ jobID: String, local: Record? = nil) async throws -> Record {
        let state: Record
        do { state = try await get("/jobs/" + jobID + "/follow-up", save: false) } catch {
            guard offline, let local, local.id == jobID else { throw error }
            state = ["job": local, "offline": true]
        }
        let job = state.obj("job")
        let pending = state.obj("pending")
        guard job.id == jobID, pending.isEmpty || pending.str("job_id") == jobID else {
            throw ServiceError(PlanStrings.wrongJob)
        }
        let saved = try local ?? cached("/jobs/" + jobID)
        guard let route = planRoute(job, jobID), planAccess(pending), planStillCurrent(route, saved) else {
            return state.adding(["blocked": true])
        }
        if let local { try recoverPlanRepair(local, state) }
        return state
    }
}

extension FieldModel {
    func companyDay(_ offset: Int = 0) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return format(calendar.date(byAdding: .day, value: offset, to: Date()) ?? Date(), "yyyy-MM-dd")
    }

    func loadPlan(_ jobID: String, local: Record) async throws -> Record {
        try await workspace.followUp(jobID, local: local)
    }

    func recheckPlan(_ state: Record, copy: @escaping @MainActor (String) -> Bool) {
        let shown = route
        let foreground = activity
        let asset = shown.page == .plan ? shown.context : record.str("asset_id")
        perform { [self] in
            checkingPlan = true
            copyResult = nil
            defer { checkingPlan = false }
            if shown.page == .job { results = [:] } else { record = [:] }
            let fresh = try await workspace.followUp(shown.id)
            guard foreground == activity, shown == route else { return }
            if shown.page == .job { results = fresh } else { record = fresh }
            guard samePlan(state, fresh), let update = customerPlanText(fresh, shown.id, asset, companyDay()) else {
                editingPlan = false
                notice = PlanStrings.changed
                return
            }
            copyResult = CopyFeedback(target: .followUp, copied: copy(update))
        }
    }
}
