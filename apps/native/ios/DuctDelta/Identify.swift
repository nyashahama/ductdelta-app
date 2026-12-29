import SwiftUI

extension FieldScreen {
    @ViewBuilder var identify: some View {
        let id = route.id
        if data.int("version") != route.version || (data.flag("pending") && !data.flag("can_identify")) {
            warning(UnitStrings.changed)
        } else if m.results.flag("unit_match"), let unit = m.results.rows("items").first {
            matchReview(unit)
        } else {
            let mode = identifyMode
            options([("existing", UnitStrings.find), ("new", UnitStrings.add)], mode) {
                set("mode", $0)
                m.results = [:]
            }
            if mode == "existing" {
                input("unit", UnitStrings.searchHint, done: findUnit)
                if m.results.flag("saved") { copy(UnitStrings.offlineUnits, .cobalt, 15, true) }
                requestAction(
                    m.results.flag("saved") ? UnitStrings.retryList : UnitStrings.search, symbol: "magnifyingglass",
                    findUnit)
                ForEach(m.results.rows("items"), id: \.id) { unit in
                    panel {
                        heading(unit.site, 20)
                        copy(unit.equipment)
                        copy(unit.str("site_address"))
                        action(UnitStrings.useUnit, primary: false) {
                            m.submit(
                                change(
                                    id, "/jobs/" + id, ["asset_id": unit.id], method: "PATCH",
                                    version: route.version
                                ).adding(["unit_preview": unit]), Route(.job, id))
                        }
                    }
                }
            } else {
                newUnit
            }
            if m.results["items"] != nil && m.results.rows("items").isEmpty {
                copy(
                    m.results.flag("saved")
                        ? UnitStrings.noSavedMatch : UnitStrings.noMatch)
            }
            let cursor = m.results.str("next_cursor")
            if m.results.flag("saved") && cursor.hasPrefix("saved-") {
                action(UnitStrings.moreSaved, primary: false) { m.search("", append: true) }
            } else if !cursor.isEmpty {
                requestAction(UnitStrings.more, primary: false) { m.search("", append: true) }
            }
        }
    }

    @ViewBuilder private func matchReview(_ unit: Record) -> some View {
        heading(UnitStrings.duplicate)
        copy(UnitStrings.compare)
        if m.results.flag("saved") { copy(UnitStrings.savedMatch, .cobalt, 15, true) }
        if !field("site").isEmpty && (!siteChosen || field("siteId") != unit.str("site_id")) {
            let location = [field("site"), field("address")].joinedNonEmpty()
            warning(UnitStrings.enteredSite(location))
        }
        if m.results.flag("model_changed") {
            warning(UnitStrings.enteredModel(field("model")))
        }
        if m.plateFlag("manufacturer") != nil || m.plateFlag("serial") != nil || m.plateFlag("model") != nil {
            warning(UnitStrings.checkNameplate)
        }
        panel {
            kicker(UnitStrings.existing)
            heading(unit.site, 21)
            copy(unit.str("site_address"))
            copy(unit.equipment, .ink, 18, true).textSelection(.enabled)
            copy([unit.str("refrigerant"), unit.str("voltage")].joinedNonEmpty())
        }
        if !field("_plate").isEmpty {
            kicker(UnitStrings.yourPhoto)
            MediaImage(workspace: workspace, id: field("_plate"), address: "", local: true).id(field("_plate"))
        }
        action(UnitStrings.link) { m.confirmUnitMatch(unit) }
        action(UnitStrings.checkEntries, primary: false) { m.results = [:] }
    }

    private var identifyMode: String {
        field("mode").fallback(workspace.offline || !field("_plate").isEmpty ? "new" : "existing")
    }

    private func identifySearch(_ path: String) {
        guard m.actionWait == 0, !m.busy else { return }
        // Falling back to saved matches can change connectivity mid-search.
        m.fields["mode"] = identifyMode
        m.search(path)
    }

    func findUnit() { identifySearch(query("/assets", [("q", field("unit")), ("limit", "50")])) }
    var siteChosen: Bool { !field("siteId").isEmpty && field("site") == field("selectedSite") }
    var matchedModel: Bool {
        field("matched") == field("manufacturer") + "|" + field("model") && !field("modelId").isEmpty
    }

    @ViewBuilder var newUnit: some View {
        if !field("_plate").isEmpty {
            MediaImage(workspace: workspace, id: field("_plate"), address: "", local: true).id(field("_plate"))
            copy(UnitStrings.photoSaved)
            requestAction(UnitStrings.readNameplate, primary: false) { m.perform { try await m.readPlate() } }
            Confirm(
                UnitStrings.removePhoto, UnitStrings.confirmRemove,
                danger: true
            ) { m.removePlate() }
            copy(UnitStrings.replacePhoto)
        }
        Photo(m: m, purpose: .nameplate)
        input("site", UnitStrings.siteName, next: siteChosen ? "manufacturer" : "address")
        if m.results.flag("saved") { copy(UnitStrings.offlineSites, .cobalt, 15, true) }
        requestAction(m.results.flag("saved") ? UnitStrings.retryList : UnitStrings.findSites, primary: false) {
            identifySearch(query("/sites", [("q", field("site")), ("limit", "50")]))
        }
        ForEach(m.results.rows("items").filter { $0["name"] != nil }, id: \.id) { site in
            link(site.str("name"), "mappin", site.str("address")) {
                for (key, value) in newSiteFields(site) { set(key, value) }
                m.results = [:]
            }
        }
        if siteChosen {
            copy(UnitStrings.selectedSite, .cobalt)
        } else {
            input("address", UnitStrings.address, next: "manufacturer")
        }
        input("manufacturer", UnitStrings.manufacturer, next: "model")
        if let prompt = m.plateFlag("manufacturer") { warning(prompt) }
        input("model", UnitStrings.model, next: "serial")
        if let prompt = m.plateFlag("model") { warning(prompt) }
        requestAction(UnitStrings.matchManuals, primary: false) {
            identifySearch(
                query("/equipment-models", [("q", [field("manufacturer"), field("model")].joinedNonEmpty(" "))]))
        }
        ForEach(m.results.rows("items").filter { $0["family"] != nil }, id: \.id) { model in
            link([model.str("manufacturer"), model.str("family")].joinedNonEmpty()) {
                set("modelId", model.id)
                set("matched", field("manufacturer") + "|" + field("model"))
                m.results = [:]
            }
        }
        if matchedModel { copy(UnitStrings.matched, .cobalt) }
        input("serial", UnitStrings.serial, next: "refrigerant")
        if let prompt = m.plateFlag("serial") { warning(prompt) }
        input("refrigerant", UnitStrings.refrigerant, next: "voltage")
        if let prompt = m.plateFlag("refrigerant") { warning(prompt) }
        input("voltage", UnitStrings.voltage)
        if let prompt = m.plateFlag("voltage") { warning(prompt) }
        Confirm(UnitStrings.confirm, UnitStrings.checkSite) {
            m.perform(createUnit)
        }
    }

    func createUnit() async throws {
        if try await m.reviewUnitMatch() { return }
        let site = siteChosen ? field("siteId") : uuid7()
        let asset = uuid7()
        let id = route.id
        var rows: [Record] = []
        if !siteChosen {
            rows.append(
                change(
                    id, "/sites",
                    [
                        "id": site, "name": try m.required("site", UnitStrings.requiredSite),
                        "address": field("address"),
                    ]))
        }
        var body: Record = [
            "id": asset, "site_id": site,
            "manufacturer_text": try m.required("manufacturer", UnitStrings.requiredMaker),
            "model_text": try m.required("model", UnitStrings.requiredModel),
        ]
        for key in ["serial", "voltage", "refrigerant"] where !field(key).isEmpty { body[key] = field(key) }
        if matchedModel { body["equipment_model_id"] = field("modelId") }
        if !field("plate").isEmpty { body["nameplate_photo_key"] = field("plate") }
        rows.append(change(id, "/assets", body))
        let preview = body.adding(["site_name": field("site"), "site_address": field("address")])
        rows.append(
            change(id, "/jobs/" + id, ["asset_id": asset], method: "PATCH", version: route.version).adding([
                "unit_preview": preview
            ]))
        try await m.save(rows, Route(.job, id))
    }
}
