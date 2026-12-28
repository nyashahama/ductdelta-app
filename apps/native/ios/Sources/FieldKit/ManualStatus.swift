import Foundation

enum ManualPresence { case unknown, empty, processing, present }

// Only the unfiltered server catalog can establish that the company has
// no documents. An offline search miss says nothing about the catalog.
func manualPresence(_ reply: Record) -> ManualPresence {
    guard let rows = reply["items"] as? [Record] else { return .unknown }
    guard let first = rows.first else { return reply.str("next_cursor").isEmpty ? .empty : .unknown }
    guard validEditID(first.id) else { return .unknown }
    return first.str("status") == "processing" ? .processing : .present
}

func validManualQuery(_ text: String) -> Bool {
    let term = text.trimmed
    return !term.isEmpty && term.unicodeScalars.count <= 300 && !term.utf8.contains(0)
}

extension ManualState {
    func summary(_ asset: Record) -> String? {
        guard !asset.id.isEmpty else { return nil }
        guard let route = unitManualRoute(asset.id, asset) else { return ManualStrings.noMatchForUnit }
        guard revision > 0 else { return nil }
        if changed.contains(route.id) { return ManualStrings.checkMatch }
        let ids = index.model(route.context).strings("ids")
        guard !ids.isEmpty else { return ManualStrings.none }
        var scans = 0
        var saved = 0
        var text = 0
        for id in ids {
            let page = index.page(id)
            if page.flag("scan") {
                scans += 1
                if available.contains(id) { saved += 1 }
            }
            if page.str("text").contains(where: { !$0.isWhitespace }) { text += 1 }
        }
        if scans == 0 {
            return text == ids.count
                ? ManualStrings.textSaved : text > 0 ? ManualStrings.partialText : ManualStrings.none
        }
        if saved == scans { return text == ids.count ? ManualStrings.textAndScans : ManualStrings.scansSaved }
        if saved > 0 { return ManualStrings.scanCount(saved, scans) }
        let need = scans == 1 ? ManualStrings.scanOnline : ManualStrings.scansOffline
        return text == ids.count ? ManualStrings.textAnd(need) : need
    }
}

extension Workspace {
    func checkManualPresence() async throws -> ManualPresence {
        guard signedIn, !offline, !updateRequired else { return .unknown }
        do { return manualPresence(try await get("/documents?limit=1", save: false)) } catch {
            if error is CancellationError || !signedIn || updateRequired { throw error }
            return .unknown
        }
    }

    var manualUpload: String? {
        guard signedIn, !updateRequired, validSession(origin, profile), allowedOrigin(origin, debug: true),
            ["admin", "lead"].contains(profile.obj("user").str("role"))
        else { return nil }
        return origin + "/admin/documents/new"
    }

    func manualAdvice() async throws -> String {
        let fallback = ManualStrings.askLead
        guard signedIn, !offline, !updateRequired else { return fallback }
        do {
            let person = try await get("/library/contact", save: false)
            let name = singleLine(person.str("name"))
            guard ["lead", "admin"].contains(person.str("role")), !name.isEmpty else { return fallback }
            return ManualStrings.ask(name)
        } catch {
            if error is CancellationError || !signedIn || updateRequired { throw error }
            return fallback
        }
    }
}
