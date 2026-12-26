import SwiftUI

extension FieldScreen {
    @ViewBuilder var identify: some View {
        let id = route.id
        if data.int("version") != route.version || (data.flag("pending") && !data.flag("can_identify")) {
            warning("This job changed. Review it before selecting equipment.")
        } else if m.results.flag("unit_match"), let unit = m.results.rows("items").first {
            matchReview(unit)
        } else {
            let mode = identifyMode
            options([("existing", "Find unit"), ("new", "Add unit")], mode) {
                set("mode", $0)
                m.results = [:]
            }
            if mode == "existing" {
                input("unit", "Site, model or serial", done: findUnit)
                if m.results.flag("saved") { copy("Showing only units saved on this phone.", .cobalt, 15, true) }
                requestAction(
                    m.results.flag("saved") ? "Retry full list" : "Find units", symbol: "magnifyingglass", findUnit)
                ForEach(m.results.rows("items"), id: \.id) { unit in
                    panel {
                        heading(unit.site, 20)
                        copy(unit.equipment)
                        copy(unit.str("site_address"))
                        action("Use this unit", primary: false) {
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
                        ? "No saved matches. Reconnect to search the full list." : "No matches found.")
            }
            let cursor = m.results.str("next_cursor")
            if m.results.flag("saved") && cursor.hasPrefix("saved-") {
                action("More saved results", primary: false) { m.search("", append: true) }
            } else if !cursor.isEmpty {
                requestAction("More results", primary: false) { m.search("", append: true) }
            }
        }
    }

    @ViewBuilder private func matchReview(_ unit: Record) -> some View {
        heading("This serial is already on file")
        copy("Compare the site and equipment before linking this job to the existing unit.")
        if m.results.flag("saved") { copy("Showing a match saved on this phone.", .cobalt, 15, true) }
        if !field("site").isEmpty && (!siteChosen || field("siteId") != unit.str("site_id")) {
            let location = [field("site"), field("address")].joinedNonEmpty()
            warning("You entered " + location + ". Linking uses the site on file.")
        }
        if m.results.flag("model_changed") {
            warning("The model on file differs from " + field("model") + ". Check the nameplate.")
        }
        if m.plateFlag("manufacturer") != nil || m.plateFlag("serial") != nil || m.plateFlag("model") != nil {
            warning("Check the manufacturer, model and serial against the original photo.")
        }
        panel {
            kicker("Unit on file")
            heading(unit.site, 21)
            copy(unit.str("site_address"))
            copy(unit.equipment, .ink, 18, true).textSelection(.enabled)
            copy([unit.str("refrigerant"), unit.str("voltage")].joinedNonEmpty())
        }
        if !field("_plate").isEmpty {
            kicker("Your nameplate photo")
            MediaImage(workspace: workspace, id: field("_plate"), address: "", local: true).id(field("_plate"))
        }
        action("Link this unit") { m.confirmUnitMatch(unit) }
        action("Check my entries", primary: false) { m.results = [:] }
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
            copy("Photo saved with this unit. Check the label and correct any details.")
            requestAction("Read nameplate", primary: false) { m.perform { try await m.readPlate() } }
            Confirm(
                "Remove photo", "Remove this label and its equipment details? The selected site stays.",
                danger: true
            ) { m.removePlate() }
            copy("Taking or choosing another photo replaces these equipment details after review.")
        }
        Photo(m: m, purpose: .nameplate)
        input("site", "Site name", next: siteChosen ? "manufacturer" : "address")
        if m.results.flag("saved") { copy("Showing only sites saved on this phone.", .cobalt, 15, true) }
        requestAction(m.results.flag("saved") ? "Retry full list" : "Find existing sites", primary: false) {
            identifySearch(query("/sites", [("q", field("site")), ("limit", "50")]))
        }
        ForEach(m.results.rows("items").filter { $0["name"] != nil }, id: \.id) { site in
            link(site.str("name"), "mappin", site.str("address")) {
                for (key, value) in newSiteFields(site) { set(key, value) }
                m.results = [:]
            }
        }
        if siteChosen {
            copy("Existing site selected", .cobalt)
        } else {
            input("address", "New site address", next: "manufacturer")
        }
        input("manufacturer", "Manufacturer", next: "model")
        if let prompt = m.plateFlag("manufacturer") { warning(prompt) }
        input("model", "Model", next: "serial")
        if let prompt = m.plateFlag("model") { warning(prompt) }
        requestAction("Match model to manuals", primary: false) {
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
        if matchedModel { copy("Model matched", .cobalt) }
        input("serial", "Serial number", next: "refrigerant")
        if let prompt = m.plateFlag("serial") { warning(prompt) }
        input("refrigerant", "Refrigerant", next: "voltage")
        if let prompt = m.plateFlag("refrigerant") { warning(prompt) }
        input("voltage", "Voltage")
        if let prompt = m.plateFlag("voltage") { warning(prompt) }
        Confirm("Confirm equipment", "Check the site, model and serial before linking this unit.") {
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
                    ["id": site, "name": try m.required("site", "the site"), "address": field("address")]))
        }
        var body: Record = [
            "id": asset, "site_id": site, "manufacturer_text": try m.required("manufacturer", "the manufacturer"),
            "model_text": try m.required("model", "the model"),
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
