import Foundation

func diagnosisRequest(_ job:String,_ unit:String,_ issue:String,_ photos:[String],_ previous:Record,audio:String = "") -> Record {
    if !previous.id.isEmpty, previous.str("job_id") == job, previous.str("expected_asset_id") == unit,
       previous.str("symptom") == issue, previous.strings("photo_keys") == photos,previous.str("audio_key") == audio { return previous }
    var body:Record = ["id":uuid7(),"job_id":job,"expected_asset_id":unit,"symptom":issue,"source":audio.isEmpty ? "typed" : "voice","photo_keys":photos]
    if !audio.isEmpty { body["audio_key"] = audio }
    return body
}

extension Workspace {
    func checkJob(_ job:Record,_ id:String,_ unit:String) throws {
        let owner = job.str("assigned_to")
        guard job.id == id, !unit.isEmpty, job.str("asset_id") == unit,
            ["open","in_progress"].contains(job.str("status")), owner.isEmpty || owner == profile.obj("user").id else {
            throw ServiceError("The job, assignment or unit changed. Review the work order.",status:409)
        }
    }

    // An uncertain response gets one recovery read. Never transfer evidence
    // to a different job, unit, or an assignment on another account.
    func beginDiagnosis(_ body:Record) async throws -> String {
        let job = body.str("job_id"), unit = body.str("expected_asset_id")
        let path = "/jobs/" + job
        try checkJob(cached(path),job,unit)
        let result: Record
        do { result = try await request("/sessions",method:"POST",body:body) }
        catch {
            let status = (error as? ServiceError)?.status ?? 0
            guard error is URLError || status >= 500 || [408,409].contains(status) else { throw error }
            let fresh = try await request(path)
            try checkJob(fresh,job,unit)
            guard !fresh.obj("session").id.isEmpty else { throw error }
            try store(path,fresh)
            result = ["session":fresh.obj("session")]
        }
        try checkJob(cached(path),job,unit)
        let session = result.obj("session")
        guard !session.id.isEmpty, session.str("job_id") == job,
            ["active","concluded"].contains(session.str("status")) else {
            throw ServiceError("Review the current visit on the work order.",status:409)
        }
        if session.id != body.id { return session.id }
        let receipt = change(session.id,"/sessions",body)
        guard validReceipt(receipt,result), try rememberReceipt(receipt,result) else {
            throw ServiceError("Check the current diagnosis before continuing.",status:409)
        }
        return session.id
    }
}

extension FieldModel {
    var issueText:String { field("symptom").fallback(record.str("reported_fault")) }
    var issueChanged:Bool { !issuePhotos(fields).isEmpty || reviewingAudio(fields) || !field("issueAudio").isEmpty ||
        !field("symptom").isEmpty && field("symptom") != record.str("reported_fault") }
    var manualRepair:Route { Route(.repair,route.id,route.context,route.version) }

    func saveIssueFields(_ next:[String:String]) {
        guard !busy else { return }
        do {
            try workspace.saveDraft(route.draft,fields:next.values.allSatisfy { $0.trimmed.isEmpty } ? nil : next)
            fields = next
        } catch { self.error = "Couldn’t save your changes. Free some space and try again." }
    }

    func removeIssueAudio() {
        saveIssueFields(fields.filter { !["pendingAudio","issueAudio","_issueAudio","_timeissueAudio","transcript","_attempt"].contains($0.key) })
    }

    func approveVoice(append:Bool) {
        guard !field("transcript").isEmpty, !field("pendingAudio").isEmpty else { return }
        var next = fields
        next["symptom"] = append ? [issueText,field("transcript")].joinedNonEmpty("\n") : field("transcript")
        next["issueAudio"] = next.removeValue(forKey:"pendingAudio")
        next.removeValue(forKey:"transcript")
        saveIssueFields(next)
    }

    func transcribe(_ audio:Data? = nil) {
        perform { [self] in
            guard flush() else { return }
            if let audio { fields = try workspace.stageMedia(route.draft,fields:fields,bytes:audio,key:"issueAudio") }
            guard actionWait == 0 else { return }
            transferProgress = "Transcribing recording"
            defer { if workspace.signedIn { fields = workspace.issueFields(route) } }
            do { try await workspace.transcribeIssue(route) }
            catch let refusal as ServiceError where refusal.status == 409 {
                transferProgress = ""
                try await load()
                guard !results.id.isEmpty else { throw refusal }
                notice = "A diagnosis started while you were recording. The recording wasn’t added. Review the typed issue and any photos."
            }
        }
    }

    func startDiagnosis() {
        perform { [self] in
            guard flush(), actionWait == 0 else { return }
            let attempt:StartedIssue
            do {
                defer { if workspace.signedIn { fields = workspace.issueFields(route) } }
                attempt = try await workspace.sendIssue(route,issueText) { transferProgress = $0 }
            }
            if attempt.received != attempt.id {
                record = try await workspace.get(route.path)
                try await loadComparison(attempt.received)
            } else { try await finishStart(attempt.received) }
        }
    }

    func closeWithoutDiagnosis() {
        perform { [self] in
            guard flush() else { return }
            let next = manualRepair
            var report = workspace.drafts.obj(next.draft)
            if !field("symptom").isEmpty { report["symptom"] = field("symptom") }
            if !report.isEmpty { try workspace.saveDraft(next.draft,fields:report) }
            try await open(next)
        }
    }

    func loadComparison(_ id:String) async throws {
        try workspace.checkJob(record,route.id,route.context)
        guard record.obj("session").id == id else { throw ServiceError("Review the current visit on the work order.",status:409) }
        let visit = try await workspace.get("/sessions/" + id)
        guard visit.id == id, visit.str("job_id") == route.id, ["active","concluded"].contains(visit.str("status")) else {
            throw ServiceError("This diagnosis is no longer active. Review the work order.",status:409)
        }
        results = visit
    }

    func addToCurrent() {
        perform { [self] in
            guard flush() else { return }
            let id = results.id
            let job = try await workspace.request(route.path)
            try workspace.checkJob(job,route.id,route.context)
            let visit = try await workspace.request("/sessions/" + id)
            guard visit.id == id,visitWritable(job,visit,user.id,workspace.queue),job.obj("session").str("status") == "active" else {
                results = [:]
                throw ServiceError("The diagnosis changed. Review the work order.",status:409)
            }
            let rows = try workspace.addObservations(route,visit,issueText)
            if rows.isEmpty { try await finishStart(id) }
            else {
                clearForm()
                try await finishSave(rows,Route(.visit,id,route.id))
            }
        }
    }

    func finishStart(_ id:String) async throws {
        try workspace.saveDraft(route.draft,fields:nil)
        clearForm()
        try await open(Route(.visit,id,route.id),replace:true)
    }
}
