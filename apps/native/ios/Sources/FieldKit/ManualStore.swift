import Foundation

struct ManualState {
    var index = ManualIndex()
    var available = Set<String>()
    var revision = 0
    func complete(_ model:String) -> Bool {
        let ids = index.model(model).strings("ids")
        return !ids.isEmpty && ids.allSatisfy { available.contains($0) }
    }
    func recent(_ model:String) -> Bool {
        let age = Int(Date().timeIntervalSince1970) - index.model(model).int("checked")
        return (0..<300).contains(age) && complete(model)
    }
}

// All disk work runs off the main actor. Closing the store prevents an
// in-flight download from recreating a cache after a technician signs out.
final class ManualStore: @unchecked Sendable {
    private let storage:Storage
    private let folder:String
    private let limit:Int
    private let lock = NSRecursiveLock()
    private var scans = [String:Scan]()
    private var state = ManualState()
    private var closed = false
    private var directory:String { folder+"\nscans" }
    private var manifest:String { folder+"\nmanifest" }
    private var library:String { folder+"\nindex" }
    init(_ storage:Storage,_ folder:String,limit:Int = 250_000_000) {
        self.storage = storage
        self.folder = folder
        self.limit = limit
    }

    func close() { lock.lock(); closed = true; lock.unlock() }

    func load() throws -> ManualState {
        lock.lock()
        defer { lock.unlock() }
        guard !closed else { throw CancellationError() }
        if state.revision == 0 {
            let index = ManualIndex(try storage.record(library))
            let records = try storage.record(manifest).rows("scans")
            for row in records where index.byID[row.id] != nil && row.int("bytes") > 0 {
                scans[row.id] = Scan(id:row.id,bytes:row.int("bytes"),used:row.int("used"))
            }
            let found = try storage.reconcileFiles(directory,scans.mapValues(\.bytes))
            scans = scans.filter { found.contains($0.key) }
            state = ManualState(index:index,available:found,revision:1)
        }
        return state
    }

    private func saveScans() throws {
        state.available = Set(scans.keys)
        state.revision += 1
        try storage.save(manifest,["scans":scans.values.map(\.saved)])
    }
    private func remove(_ ids:[String]) throws {
        if ids.isEmpty { return }
        for id in ids {
            try storage.write(directory+"\n"+id,nil)
            scans.removeValue(forKey:id)
        }
        try saveScans()
    }
    private func commit(_ index:ManualIndex) throws -> ManualState {
        try storage.save(library,index.snapshot)
        state.index = index
        state.revision += 1
        try remove(scans.keys.filter { !index.page($0).flag("scan") })
        return state
    }

    func replace(_ bundle:Record,_ model:String,_ title:String) throws -> ManualState {
        lock.lock()
        defer { lock.unlock() }
        let index = try load().index.accept(bundle,model:model,title:title)
        return try commit(index)
    }
    func forget(_ page:String) throws -> ManualState {
        lock.lock()
        defer { lock.unlock() }
        let current = try load()
        if current.index.byID[page] == nil { return current }
        return try commit(current.index.removing(page:page))
    }
    func install(_ id:String,_ png:Data,protected:Set<String>) throws -> ManualState {
        lock.lock()
        defer { lock.unlock() }
        let index = try load().index
        guard scans[id] == nil,index.page(id).flag("scan"),png.count >= 45,
              png.starts(with:[137,80,78,71,13,10,26,10]),
              png.suffix(8).elementsEqual([73,69,78,68,174,66,96,130]) else { return state }
        let keep = Set(protected.flatMap { index.model($0).strings("ids") })
        guard let evict = scanEvictions(Array(scans.values),png.count,protected:keep,limit:limit) else { return state }
        try remove(evict)
        let file = directory+"\n"+id
        try storage.write(file,png)
        scans[id] = Scan(id:id,bytes:png.count,used:Int(Date().timeIntervalSince1970))
        do { try saveScans() }
        catch {
            scans.removeValue(forKey:id)
            state.available.remove(id)
            try? storage.write(file,nil)
            throw error
        }
        return state
    }
    func read(_ id:String) throws -> Data? {
        lock.lock()
        defer { lock.unlock() }
        _ = try load()
        guard let scan = scans[id] else { return nil }
        guard let data = try storage.read(directory+"\n"+id), data.count == scan.bytes else {
            try remove([id])
            return nil
        }
        scans[id] = Scan(id:id,bytes:scan.bytes,used:Int(Date().timeIntervalSince1970))
        try saveScans()
        return data
    }
}
