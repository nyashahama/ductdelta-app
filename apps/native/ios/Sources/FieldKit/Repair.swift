import Foundation

let serviceResults = [("restored", "Repaired and checked"), ("unverified", "Unable to verify")]

extension FieldModel {
    func reportBody(edit: Bool) throws -> Record {
        let result = field("result")
        let check = singleLine(field(result))
        var lines: [String] = []
        if !field("after").isEmpty {
            guard let evidence, !stopped, let after = evidence.spec.parse(field("after")) else {
                throw ServiceError("Review the follow-up reading and original unit.")
            }
            if evidence.spec.unusual(after), field("confirmAfter") != field("after") {
                throw ServiceError("Confirm the unusual follow-up reading.")
            }
            lines.append(evidence.line(after, original: edit ? record.str("notes") : ""))
        }
        guard verificationAllowed(result, check, measured: !lines.isEmpty) else {
            throw ServiceError(
                result == "unverified"
                    ? "Explain why service could not be checked."
                    : "Choose a service result and enter a successful check or a follow-up reading.")
        }
        let original = record.str("service_result")
        if edit && !original.isEmpty && original != result {
            let old = record.str("notes")
            let previous = singleLine(serviceCheck(old, evidence).verification)
            let freshReading =
                result == "restored" && !lines.isEmpty && lines.first != old.components(separatedBy: "\n").first
            if !freshReading && (check.isEmpty || previous.caseInsensitiveCompare(check) == .orderedSame) {
                throw ServiceError("Record new evidence for the changed service result.")
            }
        }
        if !check.isEmpty { lines.append("Verification: " + check) }
        let notes = (lines + [field("notes")]).joinedNonEmpty("\n")
        guard check.unicodeScalars.count <= 500, notes.unicodeScalars.count <= 4000,
            field("symptom").unicodeScalars.count <= 4000, field("root_cause").unicodeScalars.count <= 2000,
            field("action").unicodeScalars.count <= 4000
        else { throw ServiceError("Shorten the verification, notes or repair details.") }
        var parts: [Record] = []
        var gas: [Record] = []
        let submitted = ReportCodes(fields)
        if let problem = submitted.warning {
            focusRequest = "pendingCode"
            throw ServiceError(problem)
        }
        let codes = submitted.values
        func number(_ name: String) throws -> Double {
            guard let value = amount(field(name)), value <= (name.hasPrefix("qty") ? 99_999_999.99 : 999_999.99)
            else {
                throw ServiceError("Enter a valid quantity with up to two decimal places.")
            }
            return value
        }
        let rows = SupplyRows(fields)
        supplyWarnings = rows.warnings()
        if let issue = supplyWarnings.first {
            if issue.field != "parts" && issue.field != "gas" { focusRequest = issue.field }
            throw ServiceError(issue.message)
        }
        for i in rows.parts {
            var part: Record = ["part_number": field("part\(i)"), "quantity": try number("qty\(i)")]
            if !field("desc\(i)").isEmpty { part["description"] = field("desc\(i)") }
            parts.append(part)
        }
        for i in rows.gas {
            gas.append([
                "refrigerant": field("type\(i)").uppercased(),
                "charged_lb": try number("charged\(i)"), "recovered_lb": try number("recovered\(i)"),
            ])
        }
        var body: Record = [
            "root_cause": try required("root_cause", "the confirmed cause"),
            "action": try required("action", "the completed work"),
            "notes": notes, "service_result": result, "parts_used": parts, "refrigerant": gas, "fault_codes": codes,
        ]
        if !edit {
            body["id"] = uuid7()
            body["accepted_brain_conclusion"] =
                field("accepted") == "yes" && field("root_cause") == acceptedCause(results)
                && field("proposal") == field("root_cause")
            if !field("symptom").isEmpty {
                body["symptom"] = field("symptom")
            } else if record.str("reported_fault").isEmpty
                && !["active", "concluded"].contains(record.obj("session").str("status"))
            {
                throw ServiceError("Enter the symptom.")
            }
        }
        return body
    }

    func prefill(_ report: Record) {
        fields = reportEditFields(report, evidence)
    }

    func closeOut() async throws {
        let edit = route.page == .edit
        guard edit || (route.page == .repair && repairReady) else {
            throw ServiceError("Check the visit again before saving.")
        }
        if edit {
            let reason = editProblem
            guard reason.isEmpty, actionWait == 0 else {
                throw ServiceError(reason.fallback("Wait before saving again."))
            }
            if !editChanged {
                try workspace.saveDraft(route.draft, fields: nil)
                clearForm()
                try await open(reportDestination, replace: true)
                return
            }
        }
        guard record.id == route.id, record.str("asset_id") == route.context, record.int("version") == route.version
        else {
            throw ServiceError("Review the updated work order before saving.")
        }
        if !edit { try reconcileRepair() }
        let fix = try reportBody(edit: edit)
        let session = record.obj("session")
        if edit {
            guard flush() else { return }
            let attempt = try workspace.stageEdit(route, record, fields, fix)
            fields = attempt.fields
            let response = try await workspace.sendEdit(attempt)
            guard route == attempt.route && attempt.generation == workspace.epoch else { return }
            if !response.accepted {
                editFailure = response.reason
                competingEdit = response.current
                return
            }
            clearForm()
            try await open(reportDestination, replace: true)
            notice = "Report updated"
            return
        }
        let row: Record
        if ["active", "concluded"].contains(session.str("status")) {
            row = change(session.id, "/sessions/\(session.id)/close", ["fix_record": fix])
        } else {
            row = change(
                route.id, "/jobs/\(route.id)/close",
                [
                    "fix_record": fix, "expected_asset_id": route.context,
                    "expected_fix_count": record.strings("fix_record_ids").count,
                ])
        }
        try await save([row], Route(.report, fix.id))
    }
}
