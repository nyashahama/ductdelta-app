import Foundation

let serviceResults = [("restored","Repaired and checked"),("unverified","Unable to verify")]

func verificationAllowed(_ result:String, _ text:String) -> Bool {
    let clean = text.trimmed.lowercased().replacingOccurrences(of:#"\s+"#,with:" ",options:.regularExpression)
    if clean.isEmpty || clean.range(of:#"^[. ]*(n[/.]a|[-–—])[. ]*$"#,options:.regularExpression) != nil { return false }
    if result == "unverified" { return true }
    let negative = #"\b(no test|not (tested|verified|checked|restored|working|heating|cooling)|(test|verification) (failed|did not pass|unsuccessful)|(unable to|not able to|cannot|can not|could not|did not|didn['’]t|couldn['’]t|can['’]t) (test|verify|check))\b"#
    return result == "restored" && clean.range(of:negative,options:.regularExpression) == nil
}

extension FieldModel {
    func reportBody(edit:Bool) throws -> Record {
        let result = field("result")
        let check = field(result).replacingOccurrences(of:#"\s+"#,with:" ",options:.regularExpression)
        guard verificationAllowed(result,check) else { throw ServiceError("Choose a service result and enter the check or reason.") }
        let notes = ["Verification: " + check,field("notes")].joinedNonEmpty("\n")
        guard check.count <= 500,notes.count <= 4000 else { throw ServiceError("Shorten the verification or notes.") }
        var parts: [Record] = [], gas: [Record] = []
        let codes = field("codes").components(separatedBy:",").map(\.trimmed).filter { !$0.isEmpty }
        func number(_ name:String) throws -> Double {
            guard let value = Double(field(name).replacingOccurrences(of:",",with:".")),value.isFinite,value >= 0 else {
                throw ServiceError("Enter a valid quantity.")
            }
            return value
        }
        for i in 0..<(Int(field("parts")) ?? 0) where field("removePart\(i)") != "yes" {
            let quantity = try number("qty\(i)")
            guard quantity > 0 else { throw ServiceError("Part quantity must be positive.") }
            var part:Record = ["part_number":try required("part\(i)","a part number"),"quantity":quantity]
            if !field("desc\(i)").isEmpty { part["description"] = field("desc\(i)") }
            parts.append(part)
        }
        for i in 0..<(Int(field("gas")) ?? 0) where field("removeGas\(i)") != "yes" {
            gas.append(["refrigerant":try required("type\(i)","the refrigerant").uppercased(),
                        "charged_lb":try number("charged\(i)"),"recovered_lb":try number("recovered\(i)")])
        }
        var body:Record = ["root_cause":try required("root_cause","the confirmed cause"),"action":try required("action","the completed work"),
            "notes":notes,"service_result":result,"parts_used":parts,"refrigerant":gas,"fault_codes":codes]
        if !edit {
            body["id"] = uuid7()
            body["accepted_brain_conclusion"] = field("accepted") == "yes" && field("root_cause") == field("proposal")
            if !field("symptom").isEmpty { body["symptom"] = field("symptom") }
            else if record.str("reported_fault").isEmpty && record.obj("session").id.isEmpty { throw ServiceError("Enter the symptom.") }
        }
        return body
    }

    func prefill(_ report:Record) {
        let lines = report.str("notes").components(separatedBy:"\n")
        let result = report.str("service_result")
        let verification = lines.first { $0.hasPrefix("Verification: ") }
        var form = ["result":result,"notes":lines.filter { $0 != verification }.joined(separator:"\n"),
            "codes":report.strings("fault_codes").joined(separator:", "),"root_cause":report.str("root_cause"),
            "action":report.str("action"),"parts":String(report.rows("parts_used").count),"gas":String(report.rows("refrigerant").count)]
        if let verification,!result.isEmpty { form[result] = String(verification.dropFirst("Verification: ".count)) }
        for (i,part) in report.rows("parts_used").enumerated() {
            form["part\(i)"] = part.str("part_number")
            form["desc\(i)"] = part.str("description")
            form["qty\(i)"] = (part["quantity"] as? NSNumber)?.stringValue
        }
        for (i,gas) in report.rows("refrigerant").enumerated() {
            form["type\(i)"] = gas.str("refrigerant")
            form["charged\(i)"] = (gas["charged_lb"] as? NSNumber)?.stringValue
            form["recovered\(i)"] = (gas["recovered_lb"] as? NSNumber)?.stringValue
        }
        fields = form
    }

    func closeOut() async throws {
        let edit = route.page == .edit
        let fix = try reportBody(edit:edit), session = record.obj("session")
        let row:Record
        if edit { row = change(route.id,"/fix-records/" + route.id,fix,method:"PATCH",version:route.version) }
        else if ["active","concluded"].contains(session.str("status")) {
            row = change(session.id,"/sessions/\(session.id)/close",["fix_record":fix])
        } else {
            row = change(route.id,"/jobs/\(route.id)/close",["fix_record":fix,"expected_asset_id":route.context,
                "expected_fix_count":record.strings("fix_record_ids").count])
        }
        try await save([row],Route(.report,edit ? route.id : fix.id))
    }
}
