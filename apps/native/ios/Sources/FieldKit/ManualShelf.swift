import Foundation
#if canImport(SwiftUI)
import Observation
#endif

struct ManualUnit:Equatable {
    let id:String
    let model:String
    let name:String
    init(id:String,model:String,name:String) { self.id = id; self.model = model; self.name = name }
    init?(_ asset:Record) {
        guard !asset.id.isEmpty, !asset.str("equipment_model_id").isEmpty else { return nil }
        id = asset.id
        model = asset.str("equipment_model_id")
        name = [asset.str("manufacturer_text"),asset.str("model_text")].joinedNonEmpty(" ").fallback("Unit manual")
    }
}

func manualAssignments(_ jobs:[Record],_ user:String) -> [ManualUnit] {
    let latest = Dictionary(grouping:jobs,by:\.id).compactMapValues { $0.max { $0.int("version") < $1.int("version") } }
    let units = jobs.map { $0.adding($0.obj("details")).obj("asset") }
    let equipment = Dictionary(grouping:units,by:\.id).compactMapValues { $0.max { $0.int("version") < $1.int("version") } }
    var seen = Set<String>()
    return jobs.compactMap { row in
        guard let job = latest[row.id], job.str("assigned_to") == user, ["open","in_progress"].contains(job.str("status")),
              let asset = equipment[job.str("asset_id")],let unit = ManualUnit(asset),seen.insert(unit.model).inserted else { return nil }
        return unit
    }
}

#if canImport(SwiftUI)
@Observable
#endif
@MainActor
final class ManualShelf {
    private let store:ManualStore?
    private(set) var state = ManualState()
    private(set) var downloads = [String:Task<Void,Error>]()
    private(set) var stale = Set<String>()
    var assigned:[ManualUnit] = []
    private var protected:Set<String> { Set(assigned.map(\.model)) }
    private var closed = false
    init(_ store:ManualStore? = nil) { self.store = store }
    func stop() { for task in downloads.values { task.cancel() } }
    func close() { closed = true; stop(); store?.close() }
    private func update(_ next:ManualState) throws {
        try Task.checkCancellation()
        guard !closed else { throw CancellationError() }
        if state.revision < next.revision { state = next }
    }
    func load() async throws {
        guard let store,!closed else { throw CancellationError() }
        try update(await Task.detached(priority:.utility) { try store.load() }.value)
    }
    func fetch(_ unit:ManualUnit,_ service:Workspace) async throws {
        try Task.checkCancellation()
        if let active = downloads[unit.model] { return try await active.value }
        let task = Task { try await download(unit,service) }
        downloads[unit.model] = task
        defer { downloads[unit.model] = nil }
        do {
            try await task.value
            if state.index.model(unit.model).int("checked") == 0 { stale.insert(unit.model) }
            else { stale.remove(unit.model) }
        } catch {
            if !(error is CancellationError) { stale.insert(unit.model) }
            throw error
        }
    }
    private func download(_ unit:ManualUnit,_ service:Workspace) async throws {
        guard let store,!closed else { throw CancellationError() }
        let started = state.revision
        let data = try await service.get(query("/library/prefetch",[("asset_ids",unit.id)]),save:false)
        try Task.checkCancellation()
        try update(await Task.detached(priority:.utility) { try store.replace(data,unit.model,unit.name,started:started) }.value)
        let accepted = Set(state.index.model(unit.model).strings("ids"))
        for item in data.rows("pages") where accepted.contains(item.id) && state.index.page(item.id).flag("scan")
            && !state.available.contains(item.id) && !item.str("image_url").isEmpty {
            do { _ = try await image(item.id,item.str("image_url"),service) }
            catch is CancellationError { throw CancellationError() }
            catch { if !service.signedIn || service.updateRequired || service.offline || error is URLError { throw error } }
        }
    }
    func page(_ id:String,_ service:Workspace) async throws -> Record {
        guard let store else { throw CancellationError() }
        try await load()
        do {
            let page = try await service.get("/library/pages/"+id,save:false)
            let old = state.index.page(id)
            guard page.id == id,!page.str("document_id").isEmpty,page.int("number") > 0,page["warnings"] is [String],
                  old.isEmpty || old.str("document_id") == page.str("document_id") && old.int("number") == page.int("number")
            else { throw ServiceError("Check the source page and try again.") }
            return page
        } catch {
            let status = (error as? ServiceError)?.status ?? 0
            if [403,404,410].contains(status) {
                for model in state.index.models where model.strings("ids").contains(id) { stale.insert(model.id) }
                try update(await Task.detached(priority:.utility) { try store.forget(id) }.value)
            } else if !closed,service.signedIn,!service.updateRequired, (service.offline || status >= 500 || status == 429),
                      let page = state.index.byID[id] { return page.adding(["saved":true]) }
            throw error
        }
    }
    func image(_ id:String,_ address:String,_ service:Workspace) async throws -> Data {
        guard let store,!closed,service.signedIn,!service.updateRequired else { throw CancellationError() }
        try Task.checkCancellation()
        let cached = try await Task.detached(priority:.utility) { try store.read(id) }.value
        try await load()
        if let cached { return cached }
        guard !address.isEmpty else { throw ServiceError("This scan needs a connection.") }
        let bytes = try await service.image(address)
        try Task.checkCancellation()
        let protect = protected
        try update(await Task.detached(priority:.utility) { try store.install(id,bytes,protected:protect) }.value)
        return bytes
    }
}
