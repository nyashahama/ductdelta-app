import Foundation

// One snapshot drives the inline corrections and the exact evidence text
// sent to the service. Report errors in form order, even on a long report.
struct RepairValidation {
    let warnings: [ReportWarning]
    let notes: String
    let rows: SupplyRows
    let codes: [String]

    init(_ fields: [String: String], _ record: Record, _ evidence: RepairEvidence?, edit: Bool) {
        func field(_ key: String) -> String { fields[key, default: ""].trimmed }
        var issues = [ReportWarning]()
        func warn(_ key: String, _ message: String) {
            issues.append(ReportWarning(field: key, message: message))
        }
        func text(_ key: String, _ limit: Int, _ missing: String = "") {
            let value = field(key)
            if value.isEmpty && !missing.isEmpty {
                warn(key, missing)
            } else if value.utf8.contains(0) {
                warn(key, "Remove the unsupported character.")
            } else if value.unicodeScalars.count > limit {
                warn(key, "Use at most \(limit) characters.")
            }
        }
        if !edit {
            let required =
                record.str("reported_fault").trimmed.isEmpty
                && !["active", "concluded"].contains(record.obj("session").str("status"))
            text("symptom", 4000, required ? "Enter the symptom." : "")
        }
        text("root_cause", 2000, "Enter the confirmed cause.")
        text("action", 4000, "Enter the completed work.")

        let old = edit ? record.str("notes") : ""
        var reading = ""
        let value = field("after")
        if !value.isEmpty {
            if let evidence, let after = evidence.spec.parse(value) {
                if evidence.spec.unusual(after) && field("confirmAfter") != value {
                    warn("after", "Confirm the unusual follow-up reading.")
                } else {
                    reading = evidence.line(after, original: old)
                }
            } else {
                warn(
                    "after",
                    evidence == nil
                        ? "Remove the reading or check the original unit."
                        : "Enter a reading within the physical limits for this unit.")
            }
        }
        let result = field("result")
        let selected = ["restored", "unverified"].contains(result)
        let check = selected ? singleLine(field(result)) : ""
        let original = record.str("service_result")
        if !selected {
            warn("result", "Choose the service result.")
        } else if check.utf8.contains(0) {
            warn(result, "Remove the unsupported character.")
        } else if check.unicodeScalars.count > 500 {
            warn(result, "Use at most 500 characters.")
        } else if !verificationAllowed(result, check, measured: !reading.isEmpty) {
            warn(
                result,
                result == "unverified"
                    ? "Explain why service could not be checked."
                    : "Enter a successful check or a follow-up reading.")
        } else if edit && !original.isEmpty && original != result {
            let prior = singleLine(serviceCheck(old, evidence).verification)
            let fresh =
                result == "restored" && !reading.isEmpty && reading != old.components(separatedBy: "\n").first
            if !fresh && (check.isEmpty || prior.caseInsensitiveCompare(check) == .orderedSame) {
                warn(result, "Record new evidence for the changed service result.")
            }
        }
        let submitted = ReportCodes(fields)
        codes = submitted.values
        if let message = submitted.warning { warn("pendingCode", message) }
        rows = SupplyRows(fields)
        issues += rows.warnings()
        notes = [reading, check.isEmpty ? "" : "Verification: " + check, field("notes")].joinedNonEmpty("\n")
        if field("notes").utf8.contains(0) {
            warn("notes", "Remove the unsupported character.")
        } else if notes.unicodeScalars.count > 4000 {
            warn("notes", "Shorten the notes. The check, reading and notes can use 4,000 characters in total.")
        }
        warnings = issues
    }

    func updating(_ previous: [ReportWarning]) -> [ReportWarning] {
        let submitted = Set(previous.map(\.field))
        return warnings.filter { submitted.contains($0.field) }
    }
}

extension FieldModel {
    func validatedReport(edit: Bool) -> RepairValidation {
        let check = RepairValidation(fields, record, stopped ? nil : evidence, edit: edit)
        repairSections = repairSections.revealing(check.warnings)
        reportWarnings = check.warnings
        if let first = check.warnings.first {
            focusRequest = first.field
        }
        return check
    }
}
