import Foundation

func diagnosisRequest(
    _ job: String, _ unit: String, _ issue: String, _ photos: [String], _ previous: Record, audio: String = ""
) -> Record {
    if !previous.id.isEmpty, previous.str("job_id") == job, previous.str("expected_asset_id") == unit,
        previous.str("symptom") == issue, previous.strings("photo_keys") == photos,
        previous.str("audio_key") == audio
    {
        return previous
    }
    var body: Record = [
        "id": uuid7(), "job_id": job, "expected_asset_id": unit, "symptom": issue,
        "source": audio.isEmpty ? "typed" : "voice", "photo_keys": photos,
    ]
    if !audio.isEmpty { body["audio_key"] = audio }
    return body
}

private func currentDiagnosis(_ visit: Record, _ job: String, _ unit: String) -> Bool {
    let equipment = visit.obj("equipment_at_start").id
    return !visit.id.trimmed.isEmpty && visit.str("job_id") == job
        && ["active", "concluded"].contains(visit.str("status")) && (equipment.isEmpty || equipment == unit)
}

// A new start returns its symptom. Replays and recovered job headers omit it.
private func matchesStartIssue(_ result: Record, _ sent: Record, _ user: String) -> Bool {
    guard result["event"] != nil else { return true }
    let issue = result.obj("event")
    let payload = issue.obj("payload")
    let source = payload["source"] == nil ? "typed" : payload.str("source")
    return result.obj("session").id == sent.id && !issue.id.isEmpty && issue.int("seq") == 1
        && (sent["symptom_event_id"] == nil || sent.str("symptom_event_id") == issue.id)
        && issue.str("actor") == "tech" && issue.str("actor_user_id") == user && issue.str("kind") == "symptom"
        && payload.int("v") == 1 && payload.str("text") == sent.str("symptom").trimmed
        && source == sent.str("source") && payload.str("audio_key") == sent.str("audio_key")
        && payload.strings("photo_keys") == sent.strings("photo_keys")
}

extension Workspace {
    func checkJob(_ job: Record, _ id: String, _ unit: String) throws {
        guard !id.trimmed.isEmpty, job.id == id, !unit.trimmed.isEmpty, job.str("asset_id") == unit,
            assignedWork(job, profile.obj("user").id)
        else {
            throw ServiceError("The job, assignment or unit changed. Review the work order.", status: 409)
        }
    }

    // An uncertain response gets one recovery read. Never transfer evidence
    // to a different job, unit, or an assignment on another account.
    func beginDiagnosis(_ body: Record) async throws -> String {
        let job = body.str("job_id")
        let unit = body.str("expected_asset_id")
        let path = "/jobs/" + job
        try checkJob(cached(path), job, unit)
        let changed = ServiceError("Review the current visit on the work order.", status: 409)
        guard !body.id.trimmed.isEmpty else { throw changed }
        let result: Record
        var recovered: Record?
        do { result = try await request("/sessions", method: "POST", body: body) } catch {
            let status = (error as? ServiceError)?.status ?? 0
            guard error is URLError || status >= 500 || [408, 409].contains(status) else { throw error }
            let fresh = try await request(path)
            try checkJob(fresh, job, unit)
            guard !fresh.obj("session").id.isEmpty else { throw error }
            recovered = fresh
            result = ["session": fresh.obj("session")]
        }
        // Recheck the saved work after both network calls, before a recovery
        // read can replace a newer assignment, visit or confirmed end.
        let current = try cached(path)
        let session = result.obj("session")
        try checkJob(current, job, unit)
        let link = current.obj("session")
        guard currentDiagnosis(session, job, unit), matchesStartIssue(result, body, profile.obj("user").id),
            !current.rows("ended_diagnoses").contains(where: { $0.id == session.id }),
            link.id == session.id
                ? currentDiagnosis(link, job, unit) : !["active", "concluded"].contains(link.str("status"))
        else { throw changed }
        let previous = try cached("/sessions/" + session.id)
        guard previous.isEmpty || currentDiagnosis(previous, job, unit) else { throw changed }
        if let recovered {
            guard recovered.int("version") >= current.int("version") else { throw changed }
            try store(path, recovered)
        }
        if session.id != body.id { return session.id }
        let receipt = change(session.id, "/sessions", body)
        guard validReceipt(receipt, result), try rememberReceipt(receipt, result) else {
            throw ServiceError("Check the current diagnosis before continuing.", status: 409)
        }
        return session.id
    }
}

extension FieldModel {
    var issueText: String { field("symptom").fallback(record.str("reported_fault")) }
    var issueChanged: Bool {
        !issuePhotos(fields).isEmpty || reviewingAudio(fields) || !field("issueAudio").isEmpty
            || !field("symptom").isEmpty && field("symptom") != record.str("reported_fault")
    }
    var manualRepair: Route { Route(.repair, route.id, route.context, route.version) }

    func saveIssueFields(_ next: [String: String]) {
        guard !busy else { return }
        do {
            try workspace.saveDraft(route.draft, fields: next.values.allSatisfy { $0.trimmed.isEmpty } ? nil : next)
            fields = next
        } catch { self.error = "Couldn’t save your changes. Free some space and try again." }
    }

    func removeIssueAudio() {
        saveIssueFields(
            fields.filter {
                !["pendingAudio", "issueAudio", "_issueAudio", "_timeissueAudio", "transcript", "_attempt"]
                    .contains($0.key)
            })
    }

    func approveVoice(append: Bool) {
        guard !field("transcript").isEmpty, !field("pendingAudio").isEmpty else { return }
        var next = fields
        next["symptom"] = append ? [issueText, field("transcript")].joinedNonEmpty("\n") : field("transcript")
        next["issueAudio"] = next.removeValue(forKey: "pendingAudio")
        next.removeValue(forKey: "transcript")
        saveIssueFields(next)
    }

    func transcribe(_ audio: Data? = nil) {
        perform { [self] in
            guard flush() else { return }
            if let audio {
                fields = try workspace.stageMedia(route.draft, fields: fields, bytes: audio, key: "issueAudio")
            }
            guard actionWait == 0 else { return }
            transferProgress = "Transcribing recording"
            defer { if workspace.signedIn { fields = workspace.issueFields(route) } }
            do { try await workspace.transcribeIssue(route) } catch let refusal as ServiceError
                where refusal.status == 409
            {
                transferProgress = ""
                try await load()
                guard !results.id.isEmpty else { throw refusal }
                notice =
                    "A diagnosis started while you were recording. The recording wasn’t added. Review the typed issue and any photos."
            }
        }
    }

    func startDiagnosis() {
        perform { [self] in
            guard flush(), actionWait == 0 else { return }
            let attempt: StartedIssue
            do {
                defer { if workspace.signedIn { fields = workspace.issueFields(route) } }
                attempt = try await workspace.sendIssue(route, issueText) { transferProgress = $0 }
            }
            if attempt.received != attempt.id {
                record = try await workspace.get(route.path)
                try await loadComparison(attempt.received)
            } else {
                try await finishStart(attempt.received)
            }
        }
    }

    func closeWithoutDiagnosis() {
        perform { [self] in
            guard flush() else { return }
            let next = manualRepair
            var report = workspace.drafts.obj(next.draft)
            if !field("symptom").isEmpty, workspace.earlierRepair(next) == nil, !earlierReport(report, record),
                let count = repairCount(record), let latest = try? workspace.closeEvidence(next, record),
                latest.visit.isEmpty
            {
                report["symptom"] = field("symptom")
                report["_fixCount"] = String(count)
                try workspace.saveDraft(next.draft, fields: report)
            }
            try await open(next)
        }
    }

    func loadComparison(_ id: String) async throws {
        try workspace.checkJob(record, route.id, route.context)
        guard record.obj("session").id == id else {
            throw ServiceError("Review the current visit on the work order.", status: 409)
        }
        let visit = try await workspace.get("/sessions/" + id)
        let current = try workspace.cached(route.path)
        try workspace.checkJob(current, route.id, route.context)
        guard visit.id == id, visitWritable(current, visit, user.id, workspace.queue) else {
            throw ServiceError("This diagnosis is no longer active. Review the work order.", status: 409)
        }
        results = visit
    }

    func addToCurrent() {
        perform { [self] in
            guard flush() else { return }
            let id = results.id
            let job = try await workspace.request(route.path)
            try workspace.checkJob(job, route.id, route.context)
            let visit = try await workspace.request("/sessions/" + id)
            guard visit.id == id, visitWritable(job, visit, user.id, workspace.queue),
                job.obj("session").str("status") == "active"
            else {
                results = [:]
                throw ServiceError("The diagnosis changed. Review the work order.", status: 409)
            }
            let rows = try workspace.addObservations(route, visit, issueText)
            if rows.isEmpty {
                try await finishStart(id)
            } else {
                clearForm()
                try await finishSave(rows, Route(.visit, id, route.id))
            }
        }
    }

    func finishStart(_ id: String) async throws {
        try workspace.saveDraft(route.draft, fields: nil)
        clearForm()
        try await open(Route(.visit, id, route.id), replace: true)
    }
}
