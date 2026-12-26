import Foundation

/// Account-local, disposable read copies. Jobs and directory rows share one
/// atomic index so every saved list sees a reassignment in the same commit.
/// Visit logs and reports live in separate files, with job links in the index.
final class ReadCache: @unchecked Sendable {
    private let storage: Storage
    private let root: String
    private let user: String
    private let lock = NSRecursiveLock()
    private var directory = FieldDirectory()
    private var opened = false
    private var closed = false
    private var clock = 0
    private var barrier = 0
    private var writes = [String: (committed: Int, authorized: Int)]()
    private var refusedPages = [String: Int]()
    private var refusedTerms = [String: Set<String>]()
    private var pending: String?
    private var catalog: String { root + "\ndirectory" }
    private var marker: String { root + "\ncleanup" }

    init(_ storage: Storage, _ root: String, _ user: String) {
        self.storage = storage
        self.root = root
        self.user = user
    }
    func close() {
        lock.lock()
        closed = true
        lock.unlock()
    }
    func begin() -> Int {
        lock.lock()
        defer { lock.unlock() }
        clock += 1
        return clock
    }
    func pageRefusal(_ id: String) -> Int {
        lock.lock()
        defer { lock.unlock() }
        return refusedPages[id] ?? 0
    }
    private func checkTicket(_ ticket: Int) throws {
        guard ticket >= barrier else {
            throw ServiceError("Access changed while loading. Refresh to check again.", status: 409)
        }
    }
    // Uncached replies must still respect invalidation through the journal write.
    func withCurrentAccess(_ ticket: Int, _ action: () throws -> Void) throws {
        lock.lock()
        defer { lock.unlock() }
        guard !closed else { throw CancellationError() }
        try checkTicket(ticket)
        try action()
    }
    // Commit order protects same-version data. Access follows request starts
    // or a direct local receipt. Rewriting a saved list grants no new access.
    private func written(_ path: String, _ start: Int?) {
        let authorized = max(writes[path]?.authorized ?? 0, start ?? 0)
        writes[path] = (begin(), authorized)
    }
    private func canConfirm(_ row: Record) -> Bool {
        !row.flag("refused") && !row.flag("saved") && !row.flag("pending")
    }
    // An overlapping read can confirm access to the retained revision. Keep
    // its commit time so the next read can still update same-version details.
    private func confirm(_ path: String, _ row: Record, _ old: Record?, _ ticket: Int?) {
        guard let ticket, let old, let prior = writes[path],
            prior.authorized < ticket, ticket < prior.committed,
            row.id == old.id, row.int("version") > 0, row.int("version") == old.int("version"),
            canConfirm(row), canConfirm(old)
        else { return }
        let fields =
            path.hasPrefix("/jobs/")
            ? ["tenant_id", "asset_id", "assigned_to", "status"]
            : ["tenant_id", "asset_id", "job_id", "session_id"]
        guard fields.allSatisfy({ row.str($0) == old.str($0) }) else { return }
        writes[path] = (prior.committed, ticket)
    }
    private func file(_ path: String) -> String {
        root + (helpVisit(path) == nil ? "\nrecords\n" : "\nreplies\n") + path
    }
    private func check() throws {
        guard !closed else { throw CancellationError() }
        if !opened {
            // Retire previews saved by earlier development builds only.
            try storage.clear(root + "\nphotos")
            try storage.clear(root + "\nimages")
            directory = FieldDirectory(try storage.record(catalog))
            let value = try storage.record(marker).str("path")
            pending = value.isEmpty ? nil : value
            opened = true
        }
        if let pending { try purge(pending) }
    }
    private func commit(_ next: FieldDirectory) throws {
        try storage.save(catalog, next.snapshot)
        directory = next
    }

    // Refusal is persisted before deletion, so an interrupted cleanup is retried
    // before the first cached record is returned, including on the next launch.
    func invalidate(_ request: String, _ ticket: Int) throws {
        lock.lock()
        defer { lock.unlock() }
        try check()
        let filter = ReadFilter(request)
        let path = filter.key
        if path.hasPrefix("/library/pages/") {
            refusedPages[String(path.dropFirst("/library/pages/".count))] = begin()
            return
        }
        if filter.path == "/jobs", !filter.term.isEmpty {
            // A job query is scoped to its words. Refusing site or unit
            // directory access covers every term in that picker.
            barrier = begin()
            refusedTerms[path, default: []].insert(filter.term.lowercased())
            return
        }
        if (writes[path]?.authorized ?? 0) > ticket { return }
        if path.hasPrefix("/help") {
            try storage.clear(root + "\nreplies")
            return
        }
        guard filter.directory || helpVisit(path) != nil || Self.record(path) else { return }
        barrier = begin()
        pending = path
        try purge(path)
    }

    private func purge(_ path: String) throws {
        try storage.save(marker, ["path": path])
        var next = directory
        var keys = Set([path])
        if path.hasPrefix("/jobs/"), Self.record(path) {
            let job = String(path.dropFirst(6))
            for (key, owner) in next.parents where owner == job { keys.insert(key) }
            for (key, list) in next.lists where list.strings("ids").contains(job) {
                next.lists[key] = list.adding(["ids": list.strings("ids").filter { $0 != job }])
            }
            // A removed job must not survive as a row of a different saved history.
            for (key, asset) in next.items where key.hasPrefix("/assets/") && asset["history"] != nil {
                next.items[key] = asset.adding(["history": asset.rows("history").filter { $0.str("job_id") != job }]
                )
            }
        }
        for key in keys {
            next.blocked.insert(key)
            next.items.removeValue(forKey: key)
            next.parents.removeValue(forKey: key)
            next.lists = next.lists.filter { !$0.key.hasPrefix(key + "|") }
            try storage.write(file(key), nil)
            if key.hasPrefix("/sessions/"), Self.record(key) {
                try storage.clear(root + "\nphotos\n" + String(key.dropFirst(10)))
                try storage.write(file(key + "/help"), nil)
            }
            if key.hasPrefix("/assets/"), Self.record(key) {
                try storage.write(root + "\nimages\nplate-" + String(key.dropFirst(8)), nil)
            }
        }
        if path.hasPrefix("/jobs/") || path.hasPrefix("/sessions/") {
            // Older reply-only entries have no parent job link.
            try storage.clear(root + "\nreplies")
        }
        try commit(next)
        try storage.write(marker, nil)
        pending = nil
    }

    static func record(_ path: String) -> Bool {
        let parts = path.split(separator: "/")
        return parts.count == 2
            && ["jobs", "assets", "sites", "sessions", "fix-records"].contains(String(parts[0]))
    }

    func checkPreview(_ image: EvidenceImage, ticket: Int) throws {
        lock.lock()
        defer { lock.unlock() }
        try check()
        guard barrier <= ticket, !directory.blocked.contains(image.parent) else {
            throw ServiceError(refusal(403, [:]), status: 403)
        }
    }

    private func refused(_ filter: ReadFilter) -> Bool {
        directory.blocked.contains(filter.key)
            || refusedTerms[filter.key]?.contains(filter.term.lowercased()) == true
    }

    // Back retains the original page order and cursor, but the directory is
    // authoritative for both access and the current contents of each job.
    func restored(_ request: String, _ previous: Record, ticket: Int? = nil) throws -> Record {
        lock.lock()
        defer { lock.unlock() }
        try check()
        let filter = ReadFilter(request)
        if filter.path == "/library/search" {
            // Manual matches are memory-only. Only a search started after a
            // refusal can supply a fresh match for the page.
            if ticket == nil, previous.isEmpty { return [:] }
            let start = ticket ?? previous.int("_search_ticket")
            var result = previous
            result["_search_ticket"] = start
            for key in ["hits", "parts", "fault_codes"] where previous[key] != nil {
                result[key] = previous.rows(key).filter { item in
                    let page = item.str("page_id").fallback(item.id)
                    return (refusedPages[page] ?? 0) <= start
                }
            }
            return result
        }
        if filter.path == "/equipment-models" { return previous }
        guard filter.directory, previous["items"] != nil else { return [:] }
        if refused(filter) { return ["items": [Record]()] }
        var seen = Set<String>()
        let rows = previous.rows("items").compactMap { item -> Record? in
            guard !item.id.isEmpty, seen.insert(item.id).inserted else { return nil }
            let row = directory.current(filter.path + "/" + item.id)
            guard row.id == item.id, filter.path != "/jobs" || filter.allows(row, user),
                matchesFieldRecord(row, filter.term)
            else { return nil }
            return row
        }
        var result = previous.adding(["items": rows])
        result.removeValue(forKey: "ids")
        return result
    }

    func queueAssignments(_ ids: Set<String>, _ profile: Record) throws -> [String: String] {
        lock.lock()
        defer { lock.unlock() }
        try check()
        return directory.queueAssignments(ids, profile)
    }

    // Number repairs before filtering denied rows out of a display copy.
    func reportContext(_ jobID: String) throws -> (job: Record, blocked: Set<String>)? {
        lock.lock()
        defer { lock.unlock() }
        try check()
        let job = directory.items["/jobs/" + jobID] ?? [:]
        return (job, directory.blocked)
    }

    func read(_ request: String) throws -> Record {
        lock.lock()
        defer { lock.unlock() }
        try check()
        let filter = ReadFilter(request)
        let path = filter.path
        if refused(filter) { return [:] }
        if filter.directory { return directory.results(filter, user) }
        if directory.items[path] != nil { return directory.current(path) }
        if helpVisit(path) != nil || Self.record(path) {
            let row = try storage.record(file(path))
            if path.hasPrefix("/sessions/"), Self.record(path) {
                return keepingSteps(row, directory.current("/jobs/" + row.str("job_id")).obj("session"))
            }
            return row
        }
        return [:]
    }

    @discardableResult
    func write(_ request: String, _ response: Record, ticket: Int? = nil) throws -> Record {
        lock.lock()
        defer { lock.unlock() }
        try check()
        let filter = ReadFilter(request)
        let path = filter.path
        let start = ticket ?? begin()
        try checkTicket(start)
        let now = ISO8601DateFormatter().string(from: Date())
        var next = directory
        var touched = [String]()
        if ticket != nil { next.blocked.remove(filter.key) } else if refused(filter) { return [:] }
        if filter.directory {
            guard let rows = response["items"] as? [Record] else {
                throw ServiceError("The list could not be read.")
            }
            var locations = PageLocations()
            var ids = [String]()
            var seen = Set<String>()
            var retained = [(String, Record)]()
            let confirmJobs = ticket != nil && path == "/jobs" && canConfirm(response)
            for raw in rows {
                guard !raw.id.isEmpty, seen.insert(raw.id).inserted else {
                    throw ServiceError("Check this list and try again.")
                }
                let key = path + "/" + raw.id
                if next.blocked.contains(key) { continue }
                let item = try path == "/jobs" ? checkedJob(raw) : raw
                try locations.check(path == "/assets" ? item : item.obj("asset"))
                let used = Self.upsert(&next, key, item, start, writes[key]?.committed ?? 0, now)
                if used {
                    touched.append(key)
                } else if confirmJobs, filter.allows(item, user) {
                    retained.append((key, item))
                }
                let best = next.current(key)
                if path != "/jobs" || filter.allows(best, user) { ids.append(raw.id) }
            }
            if path == "/jobs", filter.term.isEmpty, !filter.view.isEmpty {
                next.lists[filter.pageKey] = [
                    "ids": ids, "next_cursor": response.str("next_cursor"),
                    "_saved_at": ticket == nil ? response.str("_saved_at").fallback(now) : now,
                ]
            }
            // A detail read or a sibling on this page can supersede a matching
            // site or job. Check the final visible fields, retaining the cursor.
            let normalized = ids.map { next.current(path + "/" + $0) }.filter {
                !$0.isEmpty && matchesFieldRecord($0, filter.term)
            }
            next.trimDirectory()
            try commit(next)
            if let ticket {
                refusedTerms[filter.key]?.remove(filter.term.lowercased())
                if filter.term.isEmpty || path != "/jobs" { written(filter.key, ticket) }
                for (key, item) in retained { confirm(key, item, next.items[key], ticket) }
            }
            for key in touched { written(key, ticket) }
            return response.adding(["items": normalized, "_saved_at": now])
        }

        if let visit = helpVisit(path) {
            if next.blocked.contains("/sessions/" + visit) { return [:] }
            try storage.save(file(path), response)
            if directory.blocked.contains(path) { try commit(next) }
            written(path, start)
            return response
        }
        guard Self.record(path) else { return response }
        guard response.id == String(path.split(separator: "/").last ?? "") else {
            throw ServiceError("This record does not match the requested visit.")
        }
        if path.hasPrefix("/jobs/") || path.hasPrefix("/assets/") || path.hasPrefix("/sites/") {
            let item = try path.hasPrefix("/jobs/") ? checkedJob(response) : response
            let used = Self.upsert(&next, path, item, start, writes[path]?.committed ?? 0, now)
            next.trimDirectory()
            try commit(next)
            if used {
                written(path, start)
            } else if path.hasPrefix("/jobs/") {
                confirm(path, item, next.items[path], ticket)
            }
            return next.current(path)
        }

        let job = response.str("job_id")
        guard !job.isEmpty, !next.blocked.contains("/jobs/" + job),
            next.parents[path] == nil || next.parents[path] == job
        else {
            throw ServiceError("Check access to this work order.", status: 403)
        }
        let old = try storage.record(file(path))
        var resolved: Record
        if path.hasPrefix("/sessions/") {
            resolved = keepingSteps(try mergeVisit(old, response), next.current("/jobs/" + job).obj("session"))
        } else if old.int("version") > response.int("version")
            || (writes[path]?.committed ?? 0) > start && old.int("version") == response.int("version")
        {
            confirm(path, response, old, ticket)
            return old
        } else {
            resolved = response
        }
        resolved["_saved_at"] = now
        if next.parents[path] == nil || directory.blocked.contains(path) {
            next.parents[path] = job
            try commit(next)
        }
        try storage.save(file(path), resolved)
        written(path, start)
        return resolved
    }

    private static func upsert(
        _ next: inout FieldDirectory, _ key: String, _ row: Record, _ started: Int, _ written: Int, _ now: String
    ) -> Bool {
        let old = next.items[key] ?? [:]
        let same = old.int("version") == row.int("version")
        if old.int("version") > row.int("version") || same && written > started { return false }
        var item = row
        item["_saved_at"] = now
        if key.hasPrefix("/jobs/") {
            if same && ["closed", "cancelled"].contains(old.str("status")) && old.str("status") != row.str("status")
            {
                return false
            }
            if same && row["asset"] == nil && old.str("asset_id") == row.str("asset_id") {
                for name in ["asset", "fix_record_ids", "fix_record_id", "assignee"] where row[name] == nil {
                    item[name] = old[name]
                }
            }
            preserveDiagnosisHistory(&item, old)
            next.rememberUnit(item.obj("asset"))
            next.remember(key, item)
        } else if key.hasPrefix("/assets/") {
            next.rememberUnit(item)
        } else {
            next.remember(key, item)
        }
        return true
    }
}
