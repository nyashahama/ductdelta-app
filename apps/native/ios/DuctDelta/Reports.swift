import SwiftUI

extension FieldScreen {
    @ViewBuilder var repair: some View {
        let edit = route.page == .edit
        let session = data.obj("session")
        if route.page == .report { report }
        else if data.int("version") != route.version || route.context != data.str("asset_id") || route.context.isEmpty {
            warning("The record changed. Review the new version before saving.")
            copy([field("root_cause"),field("action"),field("notes")].joinedNonEmpty())
        } else {
            if !edit {
                heading(data.obj("asset").equipment)
                copy(data.str("reported_fault"))
                if !["active","concluded"].contains(session.str("status")) { input("symptom","Symptom",data.str("reported_fault")) }
                if session.str("status") == "concluded" {
                    action("Check accepted cause",primary:false) { m.perform {
                        let draft = try await workspace.request("/sessions/\(session.id)/fix-draft")
                        let cause = draft.str("root_cause")
                        guard !cause.isEmpty else { throw ServiceError("No reviewed cause has been accepted.") }
                        set("root_cause",cause); set("proposal",cause); set("accepted","yes")
                    } }
                }
            }
            input("root_cause","Confirmed cause","What did you find?",lines:2)
                .onAppear { if edit && m.fields.isEmpty { m.prefill(data) } }
            input("action","Work performed","What did you do?",lines:3)
            heading("Service at visit",21)
            options(serviceResults,field("result")) { set("result",$0) }
            if field("result") == "restored" { input("restored","How did you verify service?","Test performed and result",lines:2) }
            if field("result") == "unverified" { input("unverified","Why couldn’t you verify service?",lines:2) }
            input("codes","Fault codes","Separate codes with commas")
            supplies
            input("notes","Private service notes",lines:3)
            Confirm(edit ? "Save edits" : "Confirm and close","Check the equipment, work and service result before submitting.") {
                m.perform { try await m.closeOut() }
            }
        }
    }

    @ViewBuilder var supplies: some View {
        let parts = Int(field("parts")) ?? 0
        ForEach(0..<parts,id:\.self) { i in
            if field("removePart\(i)") != "yes" {
                panel {
                    input("part\(i)","Part number",next:"desc\(i)")
                    input("desc\(i)","Description",next:"qty\(i)")
                    input("qty\(i)","Quantity")
                    link("Remove part",danger:true) { set("removePart\(i)","yes") }
                }
            }
        }
        if parts < 30 {
            action("Add part",primary:false,symbol:"plus") { set("parts",String(parts+1)); set("qty\(parts)","1") }
        }
        let gas = Int(field("gas")) ?? 0
        ForEach(0..<gas,id:\.self) { i in
            if field("removeGas\(i)") != "yes" {
                panel {
                    input("type\(i)","Refrigerant","R-410A",next:"charged\(i)")
                    input("charged\(i)","Charged (lb)",next:"recovered\(i)")
                    input("recovered\(i)","Recovered (lb)")
                    link("Remove refrigerant",danger:true) { set("removeGas\(i)","yes") }
                }
            }
        }
        if gas < 5 {
            action("Add refrigerant",primary:false,symbol:"plus") {
                set("gas",String(gas+1)); set("charged\(gas)","0"); set("recovered\(gas)","0")
            }
        }
    }

    var customerUpdate: String {
        let check = data.str("notes").components(separatedBy:"\n").first { $0.hasPrefix("Verification: ") }
        let work = "Work performed: " + data.str("action")
        let result = data.str("service_result")
        if result == "restored", let check, verificationAllowed(result,String(check.dropFirst("Verification: ".count))) {
            return work + "\nService was working when we checked it during this visit."
        }
        if result == "unverified" { return work + "\nWe were unable to verify service during this visit." }
        return work
    }

    @ViewBuilder var report: some View {
        kicker(["Confirmed",m.format(data.str("confirmed_at"))].joinedNonEmpty())
        heading(data.str("root_cause"),27)
        copy(data.str("symptom"))
        panel {
            kicker("Work performed")
            copy(data.str("action"),.ink,18,true)
            if let label = serviceResults.first(where:{ $0.0 == data.str("service_result") })?.1 { copy(label,.cobalt,16,true) }
            if !data.str("notes").isEmpty { copy(data.str("notes")) }
            if !data.str("team_note").isEmpty { copy(data.str("team_note")) }
            if !data.strings("fault_codes").isEmpty { copy(data.strings("fault_codes").joined(separator:", ")) }
            ForEach(data.rows("parts_used").indices,id:\.self) { index in
                let part = data.rows("parts_used")[index]
                let quantity = (part["quantity"] as? NSNumber)?.stringValue ?? ""
                copy([part.str("part_number"),part.str("description"),"× " + quantity].joinedNonEmpty())
            }
            ForEach(data.rows("refrigerant").indices,id:\.self) { index in
                let gas = data.rows("refrigerant")[index]
                let charged = (gas["charged_lb"] as? NSNumber)?.stringValue ?? ""
                let recovered = (gas["recovered_lb"] as? NSNumber)?.stringValue ?? ""
                copy("\(gas.str("refrigerant")) · recovered \(recovered) lb · charged \(charged) lb")
            }
        }
        heading("Office notes")
        copy(data.str("fsm_summary")).textSelection(.enabled)
        CopyButton("Copy office notes",data.str("fsm_summary"))
        heading("Customer update")
        copy(customerUpdate)
        CopyButton("Copy customer update",customerUpdate)
        let editable = data.str("confirmed_by") == m.user.id && data.str("reviewed_at").isEmpty &&
            (timestamp(data.str("editable_until")) ?? .distantPast) > Date()
        if m.lead || editable { link("Edit report","pencil") { m.go(.edit,route.id,data.str("asset_id"),data.int("version")) } }
        if !data.str("session_id").isEmpty { link("Visit log","list.bullet") { m.go(.visit,data.str("session_id"),data.str("job_id")) } }
    }
}
