import Foundation

struct StartedIssue {
    let id: String
    let received: String
}

let photoSlots = (0..<10).map { "issuePhoto" + String($0) }

func issuePhotos(_ fields: [String: String]) -> [String] {
    photoSlots.filter { !(fields[$0] ?? "").isEmpty || !(fields["_" + $0] ?? "").isEmpty }
}

func reviewingAudio(_ fields: [String: String]) -> Bool {
    (fields["issueAudio"] ?? "").isEmpty
        && (!(fields["pendingAudio"] ?? "").isEmpty || !(fields["_issueAudio"] ?? "").isEmpty)
}

// Reorder the capture, key and upload time together. A new photo appends at the end.
func removingPhoto(_ fields: [String: String], _ slot: String) -> [String: String] {
    var next = fields
    let keep = issuePhotos(fields).filter { $0 != slot }
    for (index, destination) in photoSlots.enumerated() {
        for prefix in ["", "_", "_time"] {
            next[prefix + destination] = index < keep.count ? fields[prefix + keep[index]] : nil
        }
    }
    return next
}

extension Workspace {
    func issueFields(_ route: Route) -> [String: String] {
        drafts[route.draft] as? [String: String] ?? [:]
    }

    func stageIssuePhoto(_ route: Route, _ fields: [String: String], _ data: Data) throws -> [String: String] {
        let used = issuePhotos(fields)
        guard route.page == .start, let slot = photoSlots.first(where: { !used.contains($0) }) else {
            throw ServiceError("Review your photos. You can attach up to 10.")
        }
        return try stageMedia(route.draft, fields: fields, bytes: data, key: slot)
    }

    private func issueUpload(_ route: Route, _ slot: String, _ name: String, renew: Bool) async throws -> String {
        let fields = issueFields(route)
        let file = fields["_" + slot] ?? ""
        let saved = fields[name] ?? ""
        let now = Int(Date().timeIntervalSince1970)
        if !renew, !saved.isEmpty {
            if let stamp = Int(fields["_time" + slot] ?? "") {
                if stamp >= 0, stamp <= now, now - stamp < 86400 { return saved }
            } else {
                return saved
            }
        }
        guard !file.isEmpty, let data = try stagedMedia(file) else {
            throw ServiceError("Attachment unavailable. Remove it or capture it again.")
        }
        let key = try await upload(data, kind: slot == "issueAudio" ? "audio" : "photo")
        try Task.checkCancellation()
        var current = issueFields(route)
        guard current["_" + slot] == file else { throw CancellationError() }
        current[name] = key
        current["_time" + slot] = String(now)
        try saveDraft(route.draft, fields: current)
        return key
    }

    func transcribeIssue(_ route: Route) async throws {
        try checkJob(cached(route.path), route.id, route.context)
        for renew in [false, true] {
            let key = try await issueUpload(route, "issueAudio", "pendingAudio", renew: renew)
            do {
                let result = try await request(
                    route.path + "/symptom-transcript", method: "POST",
                    body: ["audio_key": key, "expected_asset_id": route.context])
                try Task.checkCancellation()
                var current = issueFields(route)
                guard current["pendingAudio"] == key else { throw CancellationError() }
                let text = result.str("text").trimmed
                guard !text.isEmpty else {
                    throw ServiceError("No words transcribed. Try again or type the symptom.")
                }
                current["transcript"] = text
                try saveDraft(route.draft, fields: current)
                return
            } catch let issue as ServiceError
                where !renew && issue.status == 404 && issue.code == "upload_not_found"
            { continue }
        }
    }

    func sendIssue(_ route: Route, _ issue: String, progress: (String) throws -> Void) async throws -> StartedIssue
    {
        guard !issue.isEmpty, issue.unicodeScalars.count <= 4000 else {
            throw ServiceError("Enter a symptom of up to 4,000 characters.")
        }
        try checkJob(cached(route.path), route.id, route.context)
        let fields = issueFields(route)
        guard !reviewingAudio(fields) else { throw ServiceError("Review or discard the recording first.") }
        let slots = issuePhotos(fields)
        for renew in [false, true] {
            var keys = [String]()
            var audio = ""
            if !(fields["issueAudio"] ?? "").isEmpty {
                try progress("Preparing recording")
                audio = try await issueUpload(route, "issueAudio", "issueAudio", renew: renew)
            }
            for (index, slot) in slots.enumerated() {
                try progress("Sending photo \(index + 1) of \(slots.count)")
                keys.append(try await issueUpload(route, slot, slot, renew: renew))
            }
            try Task.checkCancellation()
            try progress("")
            var current = issueFields(route)
            let previous =
                (try? JSONSerialization.jsonObject(with: Data((current["_attempt"] ?? "").utf8)) as? Record) ?? [:]
            let body = diagnosisRequest(route.id, route.context, issue, keys, previous, audio: audio)
            current["_attempt"] = String(decoding: try JSONSerialization.data(withJSONObject: body), as: UTF8.self)
            try saveDraft(route.draft, fields: current)
            do { return StartedIssue(id: body.id, received: try await beginDiagnosis(body)) } catch let error
                as ServiceError
                where !renew && error.status == 404 && error.code == "upload_not_found"
                && (!keys.isEmpty || !audio.isEmpty)
            { continue }
        }
        throw ServiceError("Check these attachments and try again.")
    }

    func addObservations(_ route: Route, _ visit: Record, _ issue: String) throws -> [Record] {
        guard visit.str("job_id") == route.id, visit.str("status") == "active", !visit.id.isEmpty,
            !reviewingAudio(issueFields(route)), issue.unicodeScalars.count <= 4000
        else {
            throw ServiceError("Review the visit and the unsent issue before continuing.")
        }
        let fields = issueFields(route)
        let events = visit.rows("events")
        let symptom = events.first { $0.str("kind") == "symptom" }?.obj("payload") ?? [:]
        var known = Set(symptom.strings("photo_keys") + events.map { $0.obj("payload").str("key") })
        var rows = [Record]()
        var files: [String: String] = [:]
        if !issue.isEmpty, issue != symptom.str("text").trimmed,
            !events.contains(where: { $0.str("kind") == "note" && $0.obj("payload").str("text").trimmed == issue })
        {
            rows.append(event(visit.id, "note", ["text": issue]))
        }
        for slot in issuePhotos(fields) {
            let key = fields[slot] ?? ""
            if !key.isEmpty, !known.insert(key).inserted { continue }
            var row = event(visit.id, "photo", key.isEmpty ? [:] : ["key": key])
            if let file = fields["_" + slot], !file.isEmpty {
                files[row.id] = file
                row["blob"] = "photo"
            }
            rows.append(row)
        }
        if !rows.isEmpty { try enqueuePhotos(rows, files: files, draft: route.draft) }
        return rows
    }
}
