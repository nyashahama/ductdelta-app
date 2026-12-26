import Foundation

struct PhotoCommit {
    let fields:[String:String]
    let row:Record?
}

extension Workspace {
    /// Never rely on the card or assignment displayed before the picker opened.
    func commitPhoto(_ photo:PhotoReview,_ route:Route,_ fields:[String:String]) throws -> PhotoCommit {
        try expireIfNeeded()
        let changed = ServiceError("This job or step changed. Discard the photo and review the work order.")
        guard signedIn,!updateRequired,let scope = photo.scope,let token = photo.token,
              scope.epoch == epoch,scope.route == route else { throw changed }
        let id = route.page == .visit ? route.context : route.id
        let source = try cached("/jobs/" + id)
        let job = jobView(source.isEmpty ? ["id":id] : source,queue)
        let user = profile.obj("user").id
        guard job.id == id,!id.isEmpty else { throw changed }
        switch scope.purpose {
        case .nameplate:
            let allowed = job.flag("pending") ? job.flag("can_identify") : assignedWork(job,user)
            guard allowed,job.int("version") == route.version,let bytes = photo.bytesForUse(token,scope) else { throw changed }
            return PhotoCommit(fields:try stageNameplate(route.draft,fields:fields,bytes:bytes),row:nil)
        case .issue:
            guard assignedWork(job,user), !job.flag("pending"), job.int("version") == route.version,
                  !route.context.isEmpty,job.str("asset_id") == route.context,job.obj("asset").id == route.context,
                  let bytes = photo.bytesForUse(token,scope) else { throw changed }
            return PhotoCommit(fields:try stageIssuePhoto(route,fields,bytes),row:nil)
        case .inspect,.visitNote:
            let visit = displayVisit(keepingSteps(try cached(route.path),job.obj("session")))
            guard visit.id == route.id,visitWritable(job,visit,user,queue),
                  let bytes = photo.bytesForUse(token,scope,missingStep(visit) ? nil : currentCard(visit)) else { throw changed }
            var details:Record = [:]
            if case .inspect(let seq) = scope.purpose { details["for_card_seq"] = seq }
            else if let note = fields["note"]?.trimmed,!note.isEmpty { details["caption"] = note }
            try attach(route.id,bytes:bytes,kind:"photo",details:details,draft:route.draft,fields:fields)
            return PhotoCommit(fields:[:],row:queue.last)
        }
    }
}

extension FieldModel {
    func discardPhoto() {
        guard !busy else { return }
        photo = PhotoReview()
        error = ""
    }

    func usePhoto() {
        guard let token = photo.token,photo.hasPreview else { return }
        perform { [self] in
            guard photo.token == token else { return }
            let purpose = photo.purpose
            let commit = try workspace.commitPhoto(photo,route,fields)
            // At this point the attachment and journal are durable. An upload
            // failure is a sync retry, never a second use of the same preview.
            photo = PhotoReview()
            clearForm()
            fields = commit.fields
            if let row = commit.row { try await finishSave([row],route) }
            else if purpose == .nameplate && !workspace.offline { try await readPlate() }
        }
    }
}

extension FieldModel {
    func readPlate() async throws {
        guard actionWait == 0 else { return }
        guard let bytes = try workspace.stagedMedia(field("_plate")) else { throw ServiceError("Choose a new photo.") }
        do {
            let key = try await workspace.upload(bytes,kind:"photo")
            set("plate",key)
            var body: Record = ["photo_key":key]
            if !field("siteId").isEmpty && field("site") == field("selectedSite") { body["site_id"] = field("siteId") }
            let response = try await workspace.request("/assets/identify",method:"POST",body:body)
            for name in ["manufacturer","model","serial","voltage","refrigerant"] {
                let value = response.obj("fields").obj(name).str("value")
                if !value.isEmpty && field(name).isEmpty { set(name,value) }
            }
            let scan = response.obj("fields")
            if field("manufacturer") == scan.obj("manufacturer").str("value") && field("model") == scan.obj("model").str("value") {
                set("modelId",response.obj("equipment_model").id)
                set("matched",field("manufacturer") + "|" + field("model"))
            }
            let existing = response.obj("existing_asset")
            if !existing.id.isEmpty {
                set("mode","existing")
                results = ["items":[existing]]
                notice = "Possible match. Compare the unit and site before linking."
            } else { notice = "Review every field against the nameplate." }
        } catch is URLError {
            notice = "Photo saved on this phone. Type the details or retry when connected."
        } catch let issue as ServiceError where issue.retryAfter == 0 && [422,503].contains(issue.status) {
            notice = "Couldn’t read the label. Type the details or try another photo."
        }
    }

}
