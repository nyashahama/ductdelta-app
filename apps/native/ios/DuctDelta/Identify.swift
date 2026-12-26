import SwiftUI

extension FieldScreen {
    @ViewBuilder var identify: some View {
        let id = route.id
        if data.int("version") != route.version || (data.flag("pending") && !data.flag("can_identify")) {
            warning("This job changed. Review it before selecting equipment.")
        } else {
            let mode = field("mode").fallback(workspace.offline ? "new" : "existing")
            options([("existing","Find unit"),("new","Add unit")],mode) { set("mode",$0); m.results = [:] }
            if mode == "existing" {
                input("unit","Site, model or serial",done:findUnit)
                action("Find units",symbol:"magnifyingglass",findUnit)
                ForEach(m.results.rows("items"),id:\.id) { unit in
                    panel {
                        heading(unit.site,20)
                        copy(unit.equipment)
                        copy(unit.str("site_address"))
                        action("Use this unit",primary:false) {
                            m.submit(change(id,"/jobs/" + id,["asset_id":unit.id],method:"PATCH",version:route.version).adding(["unit_preview":unit]),Route(.job,id))
                        }
                    }
                }
            } else { newUnit }
            if m.results["items"] != nil && m.results.rows("items").isEmpty { copy("No matches found.") }
            if !m.results.str("next_cursor").isEmpty { action("More results",primary:false) { m.search("",append:true) } }
        }
    }

    func findUnit() { m.search(query("/assets",[("q",field("unit")),("limit","50")])) }
    var siteChosen: Bool { !field("siteId").isEmpty && field("site") == field("selectedSite") }
    var matchedModel: Bool { field("matched") == field("manufacturer") + "|" + field("model") && !field("modelId").isEmpty }

    @ViewBuilder var newUnit: some View {
        if !field("_plate").isEmpty {
            MediaImage(workspace:workspace,id:field("_plate"),address:"",local:true)
            copy("Photo saved with this unit. Check the label and correct any details.")
            action("Read nameplate",primary:false) { m.perform { try await readPlate() } }
            link("Remove photo","trash",danger:true) {
                set("_plate","")
                set("plate","")
                m.flush()
            }
        } else {
            Photo { bytes in
                m.perform {
                    m.fields = try workspace.stageNameplate(route.draft,fields:m.fields,bytes:bytes)
                    if !workspace.offline { try await readPlate() }
                }
            }
        }
        input("site","Site name",next:siteChosen ? "manufacturer" : "address")
        action("Find existing sites",primary:false) { m.search(query("/sites",[("q",field("site")),("limit","50")])) }
        ForEach(m.results.rows("items").filter { $0["name"] != nil },id:\.id) { site in
            link(site.str("name"),"mappin",site.str("address")) {
                set("site",site.str("name")); set("siteId",site.id); set("selectedSite",site.str("name"))
                m.results = [:]
            }
        }
        if siteChosen { copy("Existing site selected",.cobalt) }
        else { input("address","New site address",next:"manufacturer") }
        input("manufacturer","Manufacturer",next:"model")
        input("model","Model",next:"serial")
        action("Match model to manuals",primary:false) {
            m.search(query("/equipment-models",[("q",[field("manufacturer"),field("model")].joinedNonEmpty(" "))]))
        }
        ForEach(m.results.rows("items").filter { $0["family"] != nil },id:\.id) { model in
            link([model.str("manufacturer"),model.str("family")].joinedNonEmpty()) {
                set("modelId",model.id); set("matched",field("manufacturer") + "|" + field("model"))
                m.results = [:]
            }
        }
        if matchedModel { copy("Model matched",.cobalt) }
        input("serial","Serial number",next:"refrigerant")
        input("refrigerant","Refrigerant",next:"voltage")
        input("voltage","Voltage")
        Confirm("Confirm equipment","Check the site, model and serial before linking this unit.") { m.perform(createUnit) }
    }

    func readPlate() async throws {
        guard let bytes = try workspace.stagedMedia(field("_plate")) else { throw ServiceError("Choose a new photo.") }
        do {
            let key = try await workspace.upload(bytes,kind:"photo")
            set("plate",key)
            var body: Record = ["photo_key":key]
            if siteChosen { body["site_id"] = field("siteId") }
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
                m.results = ["items":[existing]]
                m.notice = "Possible match. Compare the unit and site before linking."
            } else { m.notice = "Review every field against the nameplate." }
        } catch is URLError {
            m.notice = "Photo saved on this phone. Type the details or retry when connected."
        } catch let issue as ServiceError where [422,503].contains(issue.status) {
            m.notice = "Couldn’t read the label. Type the details or try another photo."
        }
    }

    func createUnit() async throws {
        let site = siteChosen ? field("siteId") : uuid7()
        let asset = uuid7(), id = route.id
        var rows: [Record] = []
        if !siteChosen {
            rows.append(change(id,"/sites",["id":site,"name":try m.required("site","the site"),"address":field("address")]))
        }
        var body: Record = ["id":asset, "site_id":site,"manufacturer_text":try m.required("manufacturer","the manufacturer"),
                            "model_text":try m.required("model","the model")]
        for key in ["serial","voltage","refrigerant"] where !field(key).isEmpty { body[key] = field(key) }
        if matchedModel { body["equipment_model_id"] = field("modelId") }
        if !field("plate").isEmpty { body["nameplate_photo_key"] = field("plate") }
        rows.append(change(id,"/assets",body))
        let preview = body.adding(["site_name":field("site"),"site_address":field("address")])
        rows.append(change(id,"/jobs/" + id,["asset_id":asset],method:"PATCH",version:route.version).adding(["unit_preview":preview]))
        try await m.save(rows,Route(.job,id))
    }
}
