import Foundation

func validVisitCaption(_ text: String) -> Bool {
    !text.trimmed.isEmpty && text.unicodeScalars.count <= 500 && !text.utf8.contains(0)
}

struct PhotoCommit {
    let fields: [String: String]
    let row: Record?
}

extension Workspace {
    /// Never rely on the card or assignment displayed before the picker opened.
    private func photoJob(_ scope: PhotoScope, _ route: Route) throws -> Record {
        try expireIfNeeded()
        let changed = ServiceError("This job or step changed. Discard the photo and review the work order.")
        guard signedIn, !updateRequired, scope.epoch == epoch, scope.route == route else { throw changed }
        let id = route.page == .visit ? route.context : route.id
        let source = try cached("/jobs/" + id)
        let job = jobView(source.isEmpty ? ["id": id] : source, queue)
        let user = profile.obj("user").id
        guard job.id == id, !id.isEmpty else { throw changed }
        if scope.purpose == .nameplate {
            let allowed = job.flag("pending") ? job.flag("can_identify") : assignedWork(job, user)
            guard route.page == .identify, allowed, job.int("version") == route.version else { throw changed }
        }
        return job
    }

    func commitPhoto(_ photo: PhotoReview, _ route: Route, _ fields: [String: String], caption: String? = nil)
        throws -> PhotoCommit
    {
        let changed = ServiceError("This job or step changed. Discard the photo and review the work order.")
        guard let scope = photo.scope, let token = photo.token else { throw changed }
        if let caption {
            guard scope.purpose == .visitNote, validVisitCaption(caption), caption == fields["note"]?.trimmed else {
                throw ServiceError("Review the note before using it as a caption.")
            }
        }
        let job = try photoJob(scope, route)
        let user = profile.obj("user").id
        switch scope.purpose {
        case .nameplate:
            guard let bytes = photo.bytesForUse(token, scope) else { throw changed }
            return PhotoCommit(
                fields: try stageNameplate(route.draft, fields: forNewPlate(fields), bytes: bytes), row: nil)
        case .issue:
            guard assignedWork(job, user), !job.flag("pending"), job.int("version") == route.version,
                !route.context.isEmpty, job.str("asset_id") == route.context, job.obj("asset").id == route.context,
                let bytes = photo.bytesForUse(token, scope)
            else { throw changed }
            return PhotoCommit(fields: try stageIssuePhoto(route, fields, bytes), row: nil)
        case .inspect, .visitNote:
            let visit = displayVisit(keepingSteps(try cached(route.path), job.obj("session")))
            guard visit.id == route.id, visitWritable(job, visit, user, queue),
                let bytes = photo.bytesForUse(token, scope, missingStep(visit) ? nil : currentCard(visit))
            else { throw changed }
            var details: Record = [:]
            if case .inspect(let seq) = scope.purpose {
                details["for_card_seq"] = seq
            } else if let caption {
                details["caption"] = caption
            }
            try attach(route.id, bytes: bytes, kind: "photo", details: details, draft: route.draft, fields: fields)
            return PhotoCommit(fields: [:], row: queue.last)
        }
    }
}

extension FieldModel {
    func discardPhoto() {
        guard !busy else { return }
        photo = PhotoReview()
        error = ""
    }

    func usePhoto(caption: String? = nil) {
        guard let token = photo.token, photo.hasPreview else { return }
        perform { [self] in
            guard photo.token == token else { return }
            let purpose = photo.purpose
            if purpose == .nameplate && !workspace.offline && actionWait == 0 {
                try await readPlate(photo)
                return
            }
            let commit = try workspace.commitPhoto(photo, route, fields, caption: caption)
            photo = PhotoReview()
            clearForm()
            fields = commit.fields
            if let row = commit.row {
                try await finishSave([row], route)
            } else if purpose == .nameplate {
                results = [:]
            }
        }
    }

    func removePlate() {
        guard !busy, !photo.pending, !field("_plate").isEmpty else { return }
        do {
            let kept = try workspace.removePlate(route, fields)
            clearForm()
            fields = kept
            results = [:]
            notice = ""
            error = ""
        } catch { self.error = "Couldn’t remove the photo. Check the work order and try again." }
    }

    func plateFlag(_ name: String) -> String? { plateWarning(fields, name) }

    func readPlate(_ preview: PhotoReview? = nil) async throws {
        guard actionWait == 0 else { return }
        let original = fields
        let target = route
        transferProgress = "Reading nameplate"
        defer { transferProgress = "" }
        // Cancelling recognition stops the transfer, not the photo review.
        let read = try await workspace.scanPlate(target, original, preview) {
            self.route == target && self.fields == original && self.photo.token == preview?.token
        }
        photo = PhotoReview()
        clearForm()
        fields = read.fields
        // Staging always drops the previous upload key. Remember only the
        // completed upload for this file, retaining the bytes for sync.
        if preview != nil, let key = fields["plate"] {
            set("plate", key)
            flush()
        }
        results = read.match.map { ["items": [$0]] } ?? [:]
        notice = read.notice
    }
}

private func plateSite(_ fields: [String: String]) -> [String: String] {
    var site = fields.filter {
        ["site", "address", "siteId", "selectedSite", "siteVersion", "_jobSite"].contains($0.key)
    }
    site["mode"] = "new"
    return site
}

private func forNewPlate(_ fields: [String: String]) -> [String: String] {
    // Earlier builds removed a photo by blanking _plate, leaving its read behind.
    fields["_plate"] != nil || fields["plate"] != nil ? plateSite(fields) : fields
}

func plateWarning(_ fields: [String: String], _ name: String) -> String? {
    guard let value = fields["_check_" + name], value == fields[name, default: ""].trimmed else { return nil }
    return value.isEmpty ? "Not found on the label" : "Check this against the label"
}

struct PlateRead {
    var fields: [String: String]
    var match: Record?
    var notice = "Review every field against the nameplate."

    mutating func apply(_ response: Record) {
        let scan = response.obj("fields")
        for name in ["manufacturer", "model", "serial", "voltage", "refrigerant"] {
            let item = scan.obj(name)
            let value = item.str("value").trimmed
            // Re-reading this file must respect a correction, including a cleared value.
            if fields[name, default: ""].trimmed.isEmpty && fields["_read_" + name] == nil && !value.isEmpty {
                fields[name] = value
            }
            if !fields[name, default: ""].trimmed.isEmpty { fields["_read_" + name] = "1" }
            let confidence = item.number("confidence")?.doubleValue ?? 0
            fields["_check_" + name] = value.isEmpty || !(0.8...1).contains(confidence) ? value : nil
        }
        let make = fields["manufacturer", default: ""].trimmed
        let model = fields["model", default: ""].trimmed
        let serial = fields["serial", default: ""].trimmed
        let existing = response.obj("existing_asset")
        // Refresh a suggested model without overwriting an explicit manual selection.
        if let previous = fields.removeValue(forKey: "_read_modelId"), previous == fields["modelId"] {
            fields["modelId"] = nil
            fields["matched"] = nil
        }
        guard !make.isEmpty, make.lowercased() == scan.obj("manufacturer").str("value").trimmed.lowercased() else {
            return
        }
        let id = response.obj("equipment_model").id
        let chosen = !fields["modelId", default: ""].isEmpty && fields["matched"] == make + "|" + model
        if !chosen, !id.isEmpty, !model.isEmpty,
            model.lowercased() == scan.obj("model").str("value").trimmed.lowercased()
        {
            fields["modelId"] = id
            fields["_read_modelId"] = id
            fields["matched"] = make + "|" + model
        }
        if !existing.id.isEmpty, !serial.isEmpty, serial == scan.obj("serial").str("value").trimmed,
            serial == existing.str("serial"), make.lowercased() == existing.str("manufacturer_text").lowercased()
        {
            fields["mode"] = "existing"
            match = existing
            notice = "Possible match. Compare the unit and site before linking."
        }
    }
}

extension Workspace {
    func removePlate(_ route: Route, _ fields: [String: String]) throws -> [String: String] {
        _ = try photoJob(PhotoScope(epoch: epoch, route: route, purpose: .nameplate), route)
        guard let file = fields["_plate"], !file.isEmpty, drafts.obj(route.draft).str("_plate") == file else {
            throw CancellationError()
        }
        let kept = plateSite(fields)
        try saveDraft(route.draft, fields: kept.count == 1 ? nil : kept)
        return kept
    }

    // Keep the previous file and corrections durable until the technician's
    // replacement has finished reading. A cancelled upload cannot commit.
    func scanPlate(
        _ route: Route, _ fields: [String: String], _ preview: PhotoReview?,
        current: () -> Bool
    ) async throws -> PlateRead {
        let scope = preview?.scope ?? PhotoScope(epoch: epoch, route: route, purpose: .nameplate)
        let file = fields["_plate", default: ""]
        func check() throws {
            try Task.checkCancellation()
            guard current(), scope.purpose == .nameplate, drafts.obj(route.draft).str("_plate") == file else {
                throw CancellationError()
            }
            _ = try photoJob(scope, route)
        }
        try check()
        let bytes = try preview == nil ? stagedMedia(file) : preview?.preview
        guard let bytes else { throw ServiceError("Choose a new photo.") }
        var read = PlateRead(fields: preview == nil ? fields : forNewPlate(fields))
        var key = read.fields["plate", default: ""]
        do {
            if key.isEmpty { key = try await upload(bytes, kind: "photo") }
            try check()
            var body: Record = ["photo_key": key]
            if let site = fields["siteId"], !site.isEmpty, let name = fields["site"]?.trimmed,
                !name.isEmpty, name == fields["selectedSite"]
            {
                body["site_id"] = site
            }
            let response = try await request("/assets/identify", method: "POST", body: body)
            read.apply(response)
        } catch let error as URLError {
            if error.code == .cancelled { throw CancellationError() }
            read.notice = "Photo saved on this phone. Type the details or retry when connected."
        } catch let issue as ServiceError where issue.retryAfter == 0 && [422, 503].contains(issue.status) {
            if issue.status == 422 { key = "" }
            read.notice = "Couldn’t read the label. Type the details or try another photo."
        }
        try check()
        if preview != nil { read.fields = try stageNameplate(route.draft, fields: read.fields, bytes: bytes) }
        read.fields["plate"] = key.isEmpty ? nil : key
        if preview == nil { try saveDraft(route.draft, fields: read.fields) }
        return read
    }
}
