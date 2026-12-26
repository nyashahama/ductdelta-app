import Foundation

#if canImport(SwiftUI)
import Observation
#endif

struct ManualUnit: Equatable {
    let id: String
    let model: String
    let name: String
    init(id: String, model: String, name: String) {
        self.id = id
        self.model = model
        self.name = name
    }
    init?(_ asset: Record) {
        guard validEditID(asset.id), validEditID(asset.str("equipment_model_id")),
            asset.bool("has_manuals") != false
        else { return nil }
        id = asset.id
        model = asset.str("equipment_model_id")
        name = [asset.str("manufacturer_text"), asset.str("model_text")].joinedNonEmpty(" ").fallback("Unit manual")
    }
}

func unitManualRoute(_ id: String, _ asset: Record) -> Route? {
    guard id == asset.id, asset.flag("has_manuals"), let unit = ManualUnit(asset) else { return nil }
    return Route(.library, id, unit.model)
}

extension Workspace {
    func linkedManual(_ route: Route) -> ManualUnit? {
        guard signedIn, !updateRequired, route.page == .library, validEditID(route.id),
            let asset = try? cached("/assets/" + route.id), unitManualRoute(route.id, asset) == route
        else { return nil }
        return ManualUnit(asset)
    }
}

func manualAssignments(_ jobs: [Record], _ user: String) -> [ManualUnit] {
    let latest = Dictionary(grouping: jobs, by: \.id).compactMapValues {
        $0.max { $0.int("version") < $1.int("version") }
    }
    let units = jobs.map { $0.adding($0.obj("details")).obj("asset") }
    let equipment = Dictionary(grouping: units, by: \.id).compactMapValues {
        $0.max { $0.int("version") < $1.int("version") }
    }
    var seen = Set<String>()
    return jobs.compactMap { row in
        guard let job = latest[row.id], job.str("assigned_to") == user,
            ["open", "in_progress"].contains(job.str("status")),
            let asset = equipment[job.str("asset_id")], let unit = ManualUnit(asset),
            seen.insert(unit.model).inserted
        else { return nil }
        return unit
    }
}

#if canImport(SwiftUI)
@Observable
#endif
@MainActor
final class ManualShelf {
    private let store: ManualStore?
    private(set) var state = ManualState()
    private(set) var downloads = [String: (model: String, task: Task<Void, Error>)]()
    func isDownloading(_ model: String) -> Bool { downloads.values.contains { $0.model == model } }
    private(set) var stale = Set<String>()
    var assigned: [ManualUnit] = []
    private var protected: Set<String> { Set(assigned.map(\.model)) }
    private var closed = false
    private struct Citation {
        let page: Record
        let epoch: Int
        let refusal: Int
    }
    private final class PageRead { var refreshed = Set<String>() }
    private var reading = [String: PageRead]()
    private var recent = [Citation]()
    // Only a checked page can open its temporary scan address. Never put
    // the address on disk or reuse it for a different account or page.
    private struct ScanLink {
        let id: String, document: String, address: String
        let epoch: Int, refusal: Int
    }
    private var scanLink: ScanLink?
    init(_ store: ManualStore? = nil) { self.store = store }
    func stop() { for entry in downloads.values { entry.task.cancel() } }
    func close() {
        closed = true
        scanLink = nil
        recent.removeAll()
        reading.removeAll()
        stop()
        store?.close()
    }
    private func update(_ next: ManualState, replacing model: String? = nil) throws {
        try Task.checkCancellation()
        guard !closed else { throw CancellationError() }
        if let model, !recent.isEmpty || !reading.isEmpty || scanLink != nil {
            // A replacement can omit a page, or even the whole document.
            let documents = Set(
                [state.index, next.index].flatMap { index in
                    index.model(model).strings("ids").map { index.page($0).str("document_id") }
                })
            if let link = scanLink, documents.contains(link.document) { scanLink = nil }
            recent.removeAll { documents.contains($0.page.str("document_id")) }
            for read in reading.values { read.refreshed.formUnion(documents) }
        }
        if state.revision < next.revision {
            state = next
            recent.removeAll { next.index.byID[$0.page.id] != nil }
        }
    }
    func load() async throws {
        guard let store, !closed else { throw CancellationError() }
        try update(await Task.detached(priority: .utility) { try store.load() }.value)
    }
    func fetch(_ unit: ManualUnit, _ service: Workspace) async throws {
        try Task.checkCancellation()
        guard !closed, service.manuals === self else { throw CancellationError() }
        let previous = downloads[unit.id]
        if let active = previous, active.model == unit.model, !active.task.isCancelled {
            return try await active.task.value
        }
        // A corrected model needs a new response. Let any outstanding disk
        // write finish before checking the new match for the same equipment.
        previous?.task.cancel()
        let task = Task {
            if let previous { _ = await previous.task.result }
            try Task.checkCancellation()
            try await download(unit, service)
        }
        downloads[unit.id] = (unit.model, task)
        defer { if downloads[unit.id]?.task == task { downloads[unit.id] = nil } }
        do {
            try await task.value
            if state.index.model(unit.model).int("checked") == 0 {
                stale.insert(unit.model)
            } else {
                stale.remove(unit.model)
            }
        } catch {
            if !(error is CancellationError) { stale.insert(unit.model) }
            throw error
        }
    }
    private func download(_ unit: ManualUnit, _ service: Workspace) async throws {
        guard let store, !closed, service.manuals === self else { throw CancellationError() }
        let started = state.revision
        let data: Record
        do {
            data = try await service.get(query("/library/prefetch", [("asset_ids", unit.id)]), save: false)
        } catch {
            if let failure = error as? ServiceError, [403, 404, 410].contains(failure.status) {
                try update(await Task.detached { try store.checkUnit(unit.id, changed: true) }.value)
            }
            throw error
        }
        guard data.str("equipment_model_id") == unit.model else {
            try update(await Task.detached { try store.checkUnit(unit.id, changed: true) }.value)
            throw ServiceError("The manual match changed. Refresh this unit.")
        }
        try Task.checkCancellation()
        try update(
            await Task.detached(priority: .utility) {
                _ = try store.replace(data, unit.model, unit.name, started: started)
                return try store.checkUnit(unit.id, changed: false)
            }.value, replacing: unit.model)
        let accepted = Set(state.index.model(unit.model).strings("ids"))
        for item in data.rows("pages")
        where accepted.contains(item.id) && state.index.page(item.id).flag("scan")
            && !state.available.contains(item.id) && !item.str("image_url").isEmpty
        {
            do {
                _ = try await readScan(item.id, item.str("image_url"), service, fromBundle: true)
            } catch is CancellationError { throw CancellationError() } catch {
                if !service.signedIn || service.updateRequired || service.offline || error is URLError {
                    throw error
                }
            }
        }
    }
    // Keep up to twelve text copies in access order. Allow 128 KiB of UTF-16
    // per page including warning entries. Never truncate a safety warning.
    private func remember(_ page: Record, _ epoch: Int, _ refusal: Int) {
        let text = page.str("text")
        let warnings = page.strings("warnings")
        let size =
            warnings.reduce(0) { $0 + $1.utf16.count + 16 }
            + text.utf16.count + page.str("document_title").utf16.count + page.str("kind").utf16.count
        guard size <= 65_536, !text.trimmed.isEmpty else { return }
        let copy: Record = [
            "id": page.id, "document_id": page.str("document_id"), "number": page.int("number"),
            "document_title": page.str("document_title"), "kind": page.str("kind"), "text": text,
            "warnings": warnings,
        ]
        recent.append(Citation(page: copy, epoch: epoch, refusal: refusal))
        if recent.count > 12 { recent.removeFirst() }
    }
    func page(_ id: String, _ service: Workspace) async throws -> Record {
        guard let store, service.manuals === self, !closed else { throw CancellationError() }
        let invalid = ServiceError("Check the source page and try again.")
        guard validEditID(id) else { throw invalid }
        try await load()
        let epoch = service.epoch
        let refusal = service.pageRefusal(id)
        recent.removeAll { $0.epoch != epoch || $0.page.id == id && $0.refusal != refusal }
        let read = PageRead()
        reading[id] = read
        defer { if reading[id] === read { reading[id] = nil } }
        var current: Bool {
            !closed && reading[id] === read && service.epoch == epoch && service.signedIn && !service.updateRequired
                && service.pageRefusal(id) == refusal
        }
        do {
            let page = try await service.get("/library/pages/" + id, save: false)
            try Task.checkCancellation()
            guard current else { throw CancellationError() }
            let saved = state.index.byID[id]
            let old = saved ?? recent.first { $0.page.id == id }?.page
            recent.removeAll { $0.page.id == id }
            if scanLink?.id == id { scanLink = nil }
            let document = page.str("document_id")
            guard page.id == id, validEditID(document), !page.str("document_title").trimmed.isEmpty,
                page.int("number") > 0, page["text"] is String, page["warnings"] is [String],
                old == nil || old?.str("document_id") == document && old?.int("number") == page.int("number")
            else { throw invalid }
            if read.refreshed.contains(document) {
                guard let saved else { throw invalid }
                return saved.adding(["saved": true])
            }
            let url = page.str("image_url")
            scanLink =
                url.isEmpty
                ? nil : ScanLink(id: id, document: document, address: url, epoch: epoch, refusal: refusal)
            if saved == nil { remember(page, epoch, refusal) }
            return page
        } catch {
            let status = (error as? ServiceError)?.status ?? 0
            if [403, 404, 410].contains(status) {
                if scanLink?.id == id { scanLink = nil }
                recent.removeAll { $0.page.id == id }
                for model in state.index.models where model.strings("ids").contains(id) { stale.insert(model.id) }
                try update(await Task.detached(priority: .utility) { try store.forget(id) }.value)
            } else if current, !Task.isCancelled,
                error is URLError && service.offline || status >= 500 || status == 429
            {
                if let page = state.index.byID[id] { return page.adding(["saved": true]) }
                if let index = recent.firstIndex(where: { $0.page.id == id }) {
                    let copy = recent.remove(at: index)
                    recent.append(copy)
                    return copy.page.adding(["temporary": true])
                }
            }
            throw error
        }
    }
    func image(_ id: String, _ address: String, _ service: Workspace) async throws -> Data {
        try await readScan(id, address, service, fromBundle: false)
    }

    private func readScan(_ id: String, _ address: String, _ service: Workspace, fromBundle: Bool) async throws
        -> Data
    {
        guard let store, !closed, service.manuals === self, validEditID(id) else { throw CancellationError() }
        let epoch = service.epoch
        let refusal = service.pageRefusal(id)
        let started = state.revision
        func validate() throws {
            try Task.checkCancellation()
            guard !closed, service.manuals === self, epoch == service.epoch, service.signedIn,
                !service.updateRequired,
                refusal == service.pageRefusal(id)
            else { throw CancellationError() }
            if address.isEmpty { return }
            if fromBundle && state.index.page(id).flag("scan") { return }
            guard let link = scanLink, link.id == id, link.address == address,
                link.epoch == epoch, link.refusal == refusal
            else {
                throw ServiceError("Reopen the manual page to check the scan.")
            }
        }
        try validate()
        let cached = try await Task.detached(priority: .utility) { try store.read(id) }.value
        try await load()
        try validate()
        if let cached, state.available.contains(id) { return cached }
        guard !address.isEmpty else { throw ServiceError("This scan needs a connection.") }
        let bytes = try await service.image(address)
        try validate()
        let protect = protected
        try update(
            await Task.detached(priority: .utility) {
                try store.install(id, bytes, protected: protect, started: started)
            }.value)
        try validate()
        return bytes
    }
}
