import Foundation

struct ManualState {
    var index = ManualIndex()
    var available = Set<String>()
    var revision = 0
    var changed = Set<String>()
    func complete(_ model: String) -> Bool {
        let entry = index.model(model)
        let ids = entry.strings("ids")
        // Removing a refused page clears checked even when other pages remain.
        guard entry.int("checked") > 0, !ids.isEmpty else { return false }
        return ids.allSatisfy { id in
            guard let page = index.byID[id], let scan = page.bool("scan") else { return false }
            return scan ? available.contains(id) : !page.str("text").trimmed.isEmpty
        }
    }
    func recent(_ model: String) -> Bool {
        let now = Int(Date().timeIntervalSince1970)
        let checked = index.model(model).int("checked")
        return checked > now - 300 && checked <= now && complete(model)
    }
}

// All disk work runs off the main actor. Closing the store prevents an
// in-flight download from recreating a cache after a technician signs out.
final class ManualStore: @unchecked Sendable {
    private let storage: Storage
    private let folder: String
    private let limit: Int
    private let lock = NSRecursiveLock()
    private var scans = [String: Scan]()
    private var refusedAt = [String: Int]()
    private var pending = Set<String>()
    private var state = ManualState()
    private var closed = false
    private var directory: String { folder + "\nscans" }
    private var manifest: String { folder + "\nmanifest" }
    private var library: String { folder + "\nindex" }
    private var links: String { folder + "\nunitChecks" }
    private var linksDirty = false
    private var marker: String { folder + "\ncleanup" }
    init(_ storage: Storage, _ folder: String, limit: Int = 250_000_000) {
        self.storage = storage
        self.folder = folder
        self.limit = limit
    }

    func close() {
        lock.lock()
        closed = true
        lock.unlock()
    }

    func load() throws -> ManualState {
        lock.lock()
        defer { lock.unlock() }
        try open()
        try finishRemovals()
        if linksDirty { try saveLinks(state.changed) }
        return state
    }

    private func open() throws {
        guard !closed else { throw CancellationError() }
        if state.revision == 0 {
            pending = Set(try storage.record(marker).strings("pages"))
            let index = ManualIndex(try storage.record(library))
            let records = try storage.record(manifest).rows("scans")
            for row in records where index.page(row.id).flag("scan") && row.int("bytes") > 0 {
                scans[row.id] = Scan(id: row.id, bytes: row.int("bytes"), used: row.int("used"))
            }
            let found = try storage.reconcileFiles(directory, scans.mapValues(\.bytes))
            scans = scans.filter { found.contains($0.key) }
            let changed = Set(try storage.record(links).strings("ids"))
            state = ManualState(index: index, available: found, revision: 1, changed: changed)
        }
    }

    // A different machine may still need the same model. Block only the
    // changed unit, and release it only after a verified download commits.
    private func saveLinks(_ changed: Set<String>) throws {
        try storage.save(links, ["ids": Array(changed)])
        linksDirty = false
    }
    func checkUnit(_ id: String, changed: Bool) throws -> ManualState {
        lock.lock()
        defer { lock.unlock() }
        try open()
        if changed {
            if state.changed.insert(id).inserted { state.revision += 1 }
            linksDirty = true
            try? saveLinks(state.changed)
        } else if state.changed.contains(id) {
            var verified = state.changed
            verified.remove(id)
            try saveLinks(verified)
            state.changed = verified
            state.revision += 1
        }
        return state
    }

    private func saveScans() throws {
        state.available = Set(scans.keys)
        state.revision += 1
        try storage.save(manifest, ["scans": scans.values.map(\.saved)])
    }
    private func remove(_ ids: [String]) throws {
        if ids.isEmpty { return }
        for id in ids {
            try storage.write(directory + "\n" + id, nil)
            scans.removeValue(forKey: id)
        }
        try saveScans()
    }
    private func commit(_ index: ManualIndex) throws -> ManualState {
        try storage.save(library, index.snapshot)
        state.index = index
        state.revision += 1
        try remove(scans.keys.filter { !index.page($0).flag("scan") })
        return state
    }

    func replace(_ bundle: Record, _ model: String, _ title: String, started: Int = .max) throws -> ManualState {
        lock.lock()
        defer { lock.unlock() }
        let current = try load().index
        var next = try current.accept(bundle, model: model, title: title)
        let denied = next.model(model).strings("ids").filter { (refusedAt[$0] ?? 0) > started }
        if !denied.isEmpty {
            // Filter the late model only. A newer download for another model
            // may already have restored a shared page with fresh access.
            for id in denied { next = next.removing(page: id) }
            let models = [next.model(model)] + current.models.filter { $0.id != model }
            var pages = next.byID
            for id in denied { pages[id] = current.byID[id] }
            next = ManualIndex(["models": models, "pages": pages])
        }
        return try commit(next)
    }
    func forget(_ page: String) throws -> ManualState {
        lock.lock()
        defer { lock.unlock() }
        try open()
        state.revision += 1
        refusedAt[page] = state.revision
        if state.index.byID[page] != nil { pending.insert(page) }
        // Publish the filtered shelf even if disk cleanup fails. The next
        // load, read or download must finish every outstanding removal.
        try? finishRemovals()
        return state
    }
    private func finishRemovals() throws {
        guard !pending.isEmpty else { return }
        let pages = Array(pending)
        // Journal overlapping refusals together. If the marker fails, still
        // try the index and keep the IDs in memory until cleanup succeeds.
        try? storage.save(marker, ["pages": pages])
        for page in pages where state.index.byID[page] != nil {
            state.index = state.index.removing(page: page)
        }
        state.available.subtract(pending)
        try storage.save(library, state.index.snapshot)
        try remove(pages)
        try storage.write(marker, nil)
        pending.removeAll()
    }
    func install(_ id: String, _ png: Data, protected: Set<String>, started: Int = .max) throws -> ManualState {
        lock.lock()
        defer { lock.unlock() }
        let index = try load().index
        guard (refusedAt[id] ?? 0) <= started, scans[id] == nil, index.page(id).flag("scan"), png.count >= 45,
            png.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]),
            png.suffix(8).elementsEqual([73, 69, 78, 68, 174, 66, 96, 130])
        else { return state }
        let keep = Set(protected.flatMap { index.model($0).strings("ids") })
        guard let evict = scanEvictions(Array(scans.values), png.count, protected: keep, limit: limit) else {
            return state
        }
        try remove(evict)
        let file = directory + "\n" + id
        try storage.write(file, png)
        scans[id] = Scan(id: id, bytes: png.count, used: Int(Date().timeIntervalSince1970))
        do { try saveScans() } catch {
            scans.removeValue(forKey: id)
            state.available.remove(id)
            try? storage.write(file, nil)
            throw error
        }
        return state
    }
    func read(_ id: String) throws -> Data? {
        lock.lock()
        defer { lock.unlock() }
        _ = try load()
        guard let scan = scans[id] else { return nil }
        guard let data = try storage.read(directory + "\n" + id), data.count == scan.bytes else {
            try remove([id])
            return nil
        }
        scans[id] = Scan(id: id, bytes: scan.bytes, used: Int(Date().timeIntervalSince1970))
        try saveScans()
        return data
    }
}
