import Foundation

enum NewWorkAction { case create, offline, search, retry }

func newWorkAction(offline: Bool, choosing: Bool, saveFailed: Bool) -> NewWorkAction {
    if saveFailed { return .retry }
    if choosing { return .search }
    return offline ? .offline : .create
}

private let jobForm = Route(.new).draft
private let siteKeys: Set<String> = ["site", "address", "siteId", "selectedSite", "siteVersion"]
private func siteDraft(_ id: String) -> String { Route(.identify, id, "", 1).draft }

func toggledReport(_ text: String, _ label: String) throws -> String {
    var lines = text.isEmpty ? [] : text.components(separatedBy: "\n")
    if let index = lines.firstIndex(of: label) { lines.remove(at: index) } else { lines.append(label) }
    let issue = lines.joined(separator: "\n")
    guard issue.unicodeScalars.count <= 2000 else {
        throw ServiceError("Shorten the issue before adding another report.")
    }
    return issue
}

func newSiteFields(_ site: Record) -> [String: String] {
    let name = site.str("name").trimmed
    guard !name.isEmpty else { return [:] }
    var fields = ["site": name, "address": site.str("address").trimmed]
    if !site.id.isEmpty {
        fields["siteId"] = site.id
        fields["selectedSite"] = name
        fields["siteVersion"] = String(site.int("version"))
    }
    return fields
}

func jobSiteOnly(_ fields: Record, _ id: String) -> Bool {
    !id.isEmpty && fields.str("_jobSite") == id && fields.str("mode") == "new"
        && Set(fields.keys).isSubset(of: siteKeys.union(["mode", "_jobSite"]))
}

// A search or a dismissed picker does not create a draft.
func newWorkFields(_ fields: [String: String]) -> [String: String] {
    let edits = fields.filter { siteKeys.contains($0.key) || $0.key == "fault" }
    return edits.values.allSatisfy { $0.trimmed.isEmpty } ? [:] : edits
}

func removeJobSite(_ id: String, _ drafts: inout Record) {
    let key = siteDraft(id)
    let fields = drafts.obj(key)
    guard fields.str("_jobSite") == id else { return }
    let keep = fields.filter { !siteKeys.contains($0.key) && !["_jobSite", "mode"].contains($0.key) }
    drafts[key] = keep.isEmpty ? nil : keep
}

func discardingJobSite(_ removed: [Record], _ drafts: Record) -> Record {
    var next = drafts
    for row in removed where row.str("path") == "/v1/jobs" && row.obj("body").id == row.str("resource_id") {
        removeJobSite(row.str("resource_id"), &next)
    }
    return next
}

extension Workspace {
    var newWorkID: String { drafts.obj(jobForm).str("_newID") }
    var savedNewWork: [String: String] {
        refreshSiteChoice(newWorkFields(drafts[jobForm] as? [String: String] ?? [:]))
    }

    func refreshSiteChoice(_ fields: [String: String]) -> [String: String] {
        guard let id = fields["siteId"], UUID(uuidString: id) != nil, fields["site"] == fields["selectedSite"],
            let row = try? cached("/sites/" + id), row.id == id, !row.str("name").trimmed.isEmpty,
            row.int("version") > (Int(fields["siteVersion"] ?? "") ?? 0)
        else { return fields }
        return fields.merging(newSiteFields(row)) { _, new in new }
    }

    func withJobSite(_ job: Record) -> Record {
        let id = job.id
        let key = siteDraft(id)
        guard !id.isEmpty, job.str("asset_id").isEmpty, job.obj("asset").isEmpty, job.str("status") == "open",
            let draft = drafts[key] as? [String: String], draft["_jobSite"] == id,
            assignedWork(job, profile.obj("user").id)
                || (job.str("assigned_to").isEmpty
                    && queue.contains {
                        $0.str("path") == "/v1/jobs" && $0.str("resource_id") == id && $0.obj("body").id == id
                    })
        else { return job }
        let site = refreshSiteChoice(draft)
        return job.adding(["asset": ["site_name": site["site"] ?? "", "site_address": site["address"] ?? ""]])
    }

    // Called inside the work journal transaction. Transfer the site exactly once.
    // A retry of the pending POST must never overwrite a technician's later edits.
    func newWorkDrafts(_ old: [Record], _ next: [Record], _ proposed: Record) -> Record {
        var edits = proposed
        if let raw = proposed[jobForm] as? [String: String] {
            var fields = newWorkFields(raw)
            if !fields.isEmpty {
                let reserved = raw["_newID"] ?? ""
                let valid = UUID(uuidString: reserved).map { $0.uuid.6 >> 4 == 7 && $0.uuid.8 >> 6 == 2 } ?? false
                fields["_newID"] = newWorkID.fallback(valid ? reserved : uuid7())
            }
            edits[jobForm] = fields.isEmpty ? nil : fields
        }
        let before = Set(old.map(\.id))
        let after = Set(next.map(\.id))
        for row in next where !before.contains(row.id) {
            let id = row.str("resource_id")
            let path = row.str("path")
            let key = siteDraft(id)
            guard edits[key] == nil else { continue }
            if path == "/v1/jobs", row.obj("body").id == id {
                let site = newSiteFields(row.obj("site_preview"))
                if !site.isEmpty { edits[key] = site.merging(["mode": "new", "_jobSite": id]) { _, new in new } }
            } else if path == "/v1/jobs/" + id, !row.obj("body").str("asset_id").isEmpty,
                let fields = drafts[key] as? [String: String], fields["_jobSite"] == id
            {
                var site = fields.filter { siteKeys.contains($0.key) }
                site["mode"] = "new"
                site["_jobSite"] = id
                edits[key] = site
            }
        }
        for row in old where !after.contains(row.id) {
            let id = row.str("resource_id")
            let path = row.str("path")
            guard row["end_drafts"] == nil, path == "/v1/jobs/" + id + "/cancel" || path == "/v1/jobs/" + id,
                edits.obj(siteDraft(id)).str("_jobSite") == id,
                let receipt = try? cached("/jobs/" + id), receipt.id == id
            else { continue }
            if receipt.str("status") == "cancelled" || !receipt.str("asset_id").isEmpty {
                removeJobSite(id, &edits)
            }
        }
        return edits
    }

    // Return the updated draft for review if either the draft or its location changed.
    func restartNewWork(_ expected: [String: String], epoch generation: Int, key: String? = nil) throws -> [String:
        String]?
    {
        try expireIfNeeded()
        guard signedIn, !updateRequired, generation == epoch else {
            throw ServiceError("Reopen the form to check this account.")
        }
        let current = savedNewWork
        guard key == nil || key == newWorkID, current == newWorkFields(expected) else { return current }
        try saveDraft(jobForm, fields: nil)
        return nil
    }

    func queueNewJob(_ fields: [String: String], id: String) throws {
        try expireIfNeeded()
        guard signedIn, !updateRequired, UUID(uuidString: id) != nil,
            !queue.contains(where: { $0.str("resource_id") == id }), drafts[siteDraft(id)] == nil,
            try cached("/jobs/" + id).isEmpty
        else { throw ServiceError("Check the saved job before creating another.") }
        let choice = refreshSiteChoice(fields)
        let issue = (fields["fault"] ?? "").trimmed
        let name = (choice["site"] ?? "").trimmed
        let address = (choice["address"] ?? "").trimmed
        let site = choice["siteId"] ?? ""
        guard issue.unicodeScalars.count <= 2000 else {
            throw ServiceError("Use up to 2,000 characters for the reported issue.")
        }
        guard name.unicodeScalars.count <= 200, address.unicodeScalars.count <= 500,
            !name.isEmpty || (address.isEmpty && site.isEmpty),
            site.isEmpty || (UUID(uuidString: site) != nil && name == choice["selectedSite"])
        else {
            throw ServiceError("Check the site name and address or clear the site.")
        }
        var body: Record = ["id": id]
        if !issue.isEmpty { body["reported_fault"] = issue }
        var row = change(id, "/jobs", body)
        if !name.isEmpty {
            var preview: Record = ["name": name, "address": address]
            if !site.isEmpty {
                preview["id"] = site
                preview["version"] = Int(choice["siteVersion"] ?? "") ?? 0
            }
            row["site_preview"] = preview
        }
        try enqueue([row], draft: jobForm)
    }
}

let commonReports = ["No cooling", "No heat", "Water leak", "Poor airflow", "Unusual noise"]

extension FieldModel {
    func toggleNewReport(_ label: String) {
        guard !busy, route.page == .new else { return }
        do {
            set("fault", try toggledReport(fields["fault"] ?? "", label))
            error = ""
        } catch { self.error = error.localizedDescription }
    }

    func pickJobSite(_ site: Record = [:], new: Bool = false) {
        guard !busy, route.page == .new else { return }
        let chosen = newSiteFields(site)
        results = [:]
        fields = fields.filter { !siteKeys.contains($0.key) && $0.key != "siteQuery" }.merging(chosen) { _, new in
            new
        }
        fields["siteMode"] = new ? "new" : nil
        set("site", chosen["site"] ?? "")
        focusRequest = new ? "site" : "section-selected-site"
        error = ""
    }

    func cancelJobSiteSearch() {
        fields["siteMode"] = nil
        fields["siteQuery"] = nil
        focusRequest = "section-selected-site"
        results = [:]
        error = ""
    }

    func findJobSites(more: Bool = false, retry: Bool = false) {
        guard !busy, route.page == .new else { return }
        let opening = field("siteMode") != "find"
        focusRequest = ""
        fields["siteMode"] = "find"
        let term = field("siteQuery")
        let previous = more ? results : [:]
        let base = query("/sites", [("q", term), ("limit", "50")])
        if !more { results = [:] }
        perform { [self] in
            do {
                let data = try await workspace.directoryPage(
                    base, previous: previous, preferSaved: opening && !retry)
                guard route.page == .new, field("siteMode") == "find", field("siteQuery") == term else { return }
                let sites = data.rows("items").filter { !$0.str("name").trimmed.isEmpty }
                results = data.adding(["items": sites, "term": term])
            } catch let failure as ServiceError where [403, 404, 410].contains(failure.status) {
                results = [:]
                throw failure
            }
        }
    }

    func createNewWork() {
        let generation = workspace.epoch
        perform { [self] in
            guard route.page == .new, generation == workspace.epoch else { return }
            let id = workspace.newWorkID.fallback(uuid7())
            try workspace.queueNewJob(fields, id: id)
            clearForm()
            try await open(Route(.job, id), replace: true)
            // A server refusal belongs to this saved job. Never redirect to the queue.
            if !workspace.offline { resume() }
        }
    }
}
