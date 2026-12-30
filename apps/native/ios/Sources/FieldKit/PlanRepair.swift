import Foundation

private let planMarker = "_repairAtPlan"

// The form accepts compact dates and preserves outer whitespace in drafts.
private func matchesPlanDraft(_ fields: [String: String], _ body: Record) -> Bool {
    guard body.count == planFields.count else { return false }
    return planFields.allSatisfy { key in
        guard let typed = fields[key]?.trimmed, !typed.isEmpty else { return false }
        return key == "update_by" ? planDate(typed) == body.str(key) : typed == body.str(key)
    }
}

// The follow-up receipt omits the diagnosis and repair history. Bind the
// local form to the submitted plan before sending, then compare it against
// the next full job and the saved plan, including after a lost response.
extension Workspace {
    private func planStamp(_ source: Route, _ job: Record, _ form: Record, _ plan: Record) throws -> String? {
        let unit = job.obj("asset")
        let visit = job.obj("session")
        let assigned = job.obj("assignee")
        let user = profile.obj("user").id
        let tenant = profile.obj("tenant").id
        let active = ["active", "concluded"].contains(visit.str("status"))
        let current = Route(.repair, source.id, source.context, job.int("version"))
        guard let account = profileScope(origin, profile), validSession(origin, profile), !updateRequired,
            source.version > 0, validReportSession(source.id), validReportSession(source.context),
            job.id == source.id, job.str("asset_id") == source.context, unit.id == source.context,
            assignedWork(job, user), assigned.isEmpty || assigned.id == user && assigned.flag("active"),
            [job, unit, assigned, visit, plan].allSatisfy({
                !$0.flag("refused") && ($0["tenant_id"] == nil || $0.str("tenant_id") == tenant)
            }),
            !job.flag("pending"), !job.flag("saved"),
            visit.isEmpty || (visit.str("job_id") == source.id && validReportSession(visit.id)),
            form.str("_evidence").prefix(while: { $0 != "\n" }) == (active ? visit.id : ""),
            !form.str("_evidence").isEmpty, !guidedRepair(form) || active,
            let check = try? closeEvidence(current, job), !check.refused,
            planFields.allSatisfy({ !plan.str($0).trimmed.isEmpty })
        else { return nil }

        let identity = ["assigned_to", "status", "opened_at", "reported_fault", "fix_record_id"].map { job.str($0) }
        let equipment = ["site_id", "serial", "model_text", "manufacturer_text", "equipment_model_id"].map {
            unit.str($0)
        }
        let session = [visit.id, visit.str("status"), visit.str("created_at")]
        let input: [Any] = [
            account, source.draft, identity, equipment, session, job.rows("ended_diagnoses").map(\.id),
            job.strings("fix_record_ids"), planFields.map { plan.str($0) }, form.filter { $0.key != planMarker },
        ]
        let data = try JSONSerialization.data(withJSONObject: input, options: .sortedKeys)
        return localStamp(data)
    }

    func submitPlan(_ route: Route, _ body: Record, _ key: String) async throws {
        guard route.page == .plan, (1..<Int(Int32.max)).contains(route.version), !key.isEmpty,
            let submitted = drafts[route.draft] as? [String: String], submitted["_key"] == key,
            matchesPlanDraft(submitted, body)
        else {
            throw ServiceError(PlanStrings.review)
        }
        let source = Route(.repair, route.id, route.context, route.version)
        let job = try cached(source.path)
        guard planStillCurrent(route, job) else { throw ServiceError(PlanStrings.checkJob) }
        let form = drafts.obj(source.draft)
        if !form.isEmpty, job.int("version") == route.version, let stamp = try planStamp(source, job, form, body) {
            try saveDraft(source.draft, fields: form.adding([planMarker: stamp]))
        }
        let receipt = try await request(route.path, method: "POST", body: body, key: key, version: route.version)
        // A save and a replay both return the job from the original one-version update.
        let expected = Route(.plan, route.id, route.context, route.version + 1)
        guard planRoute(receipt, route.id) == expected, drafts[route.draft] as? [String: String] == submitted
        else {
            throw ServiceError(PlanStrings.unconfirmed)
        }
        try saveDraft(route.draft, fields: nil)
    }

    @discardableResult func recoverPlanRepair(_ local: Record, _ state: Record) throws -> Route? {
        let version = local.int("version")
        let asset = local.str("asset_id")
        guard version > 1, !offline, !state.flag("offline"), !state.flag("blocked") else { return nil }
        let target = Route(.repair, local.id, asset, version)
        let source = Route(.repair, local.id, asset, version - 1)
        let form = drafts.obj(source.draft)
        let stamp = form.str(planMarker)
        let job = state.obj("job")
        let plan = state.obj("pending")
        guard !stamp.isEmpty, drafts[target.draft] == nil,
            job.id == local.id, job.int("version") == version, job.str("asset_id") == asset,
            job.str("assigned_to") == local.str("assigned_to"), job.str("status") == local.str("status"),
            !job.flag("refused"), job["tenant_id"] == nil || job.str("tenant_id") == profile.obj("tenant").id,
            plan.str("job_id") == local.id,
            try planStamp(source, local, form, plan) == stamp
        else { return nil }
        let latest = try cached(target.path)
        guard latest.int("version") == version, try planStamp(source, latest, form, plan) == stamp else {
            return nil
        }
        try movePlanRepair(source.draft, target.draft, form.filter { $0.key != planMarker })
        return target
    }

    func resumePlanRepair(_ route: Route, _ job: Record) async throws -> Route? {
        let version = job.int("version")
        guard route.page == .repair, version > 1, route.id == job.id, route.context == job.str("asset_id"),
            route.version == version || route.version == version - 1, !offline, !job.flag("saved"),
            assignedWork(job, profile.obj("user").id), !job.flag("pending"),
            drafts[Route(.repair, job.id, route.context, version).draft] == nil,
            !drafts.obj(Route(.repair, job.id, route.context, version - 1).draft).str(planMarker).isEmpty
        else { return nil }
        let state = try await followUp(job.id)
        return try recoverPlanRepair(job, state)
    }
}
