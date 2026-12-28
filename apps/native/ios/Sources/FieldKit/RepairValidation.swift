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
                warn(key, CommonStrings.unsupported)
            } else if value.unicodeScalars.count > limit {
                warn(key, ReportStrings.limit(limit))
            }
        }
        if !edit {
            let required =
                record.str("reported_fault").trimmed.isEmpty
                && !["active", "concluded"].contains(record.obj("session").str("status"))
            text("symptom", 4000, required ? ReportStrings.symptomRequired : "")
        }
        text("root_cause", 2000, ReportStrings.enterCause)
        text("action", 4000, ReportStrings.enterWork)

        let old = edit ? record.str("notes") : ""
        var reading = ""
        let value = field("after")
        if !value.isEmpty {
            if let evidence, let after = evidence.spec.parse(value) {
                if evidence.spec.unusual(after) && field("confirmAfter") != value {
                    warn("after", ReportStrings.confirmUnusual)
                } else {
                    reading = evidence.line(after, original: old)
                }
            } else {
                warn(
                    "after",
                    evidence == nil
                        ? ReportStrings.checkUnit
                        : ReadingStrings.limits)
            }
        }
        let result = field("result")
        let selected = ["restored", "unverified"].contains(result)
        let check = selected ? singleLine(field(result)) : ""
        let original = record.str("service_result")
        if !selected {
            warn("result", ReportStrings.chooseResult)
        } else if check.utf8.contains(0) {
            warn(result, CommonStrings.unsupported)
        } else if check.unicodeScalars.count > 500 {
            warn(result, ReportStrings.checkLimit)
        } else if !verificationAllowed(result, check, measured: !reading.isEmpty) {
            warn(
                result,
                result == "unverified"
                    ? ReportStrings.explainMissing
                    : ReportStrings.enterCheck)
        } else if edit && !original.isEmpty && original != result {
            let prior = singleLine(serviceCheck(old, evidence).verification)
            let fresh =
                result == "restored" && !reading.isEmpty && reading != old.components(separatedBy: "\n").first
            if !fresh && (check.isEmpty || prior.caseInsensitiveCompare(check) == .orderedSame) {
                warn(result, ReportStrings.newEvidence)
            }
        }
        let submitted = ReportCodes(fields)
        codes = submitted.values
        if let message = submitted.warning { warn("pendingCode", message) }
        rows = SupplyRows(fields)
        issues += rows.warnings()
        notes = [reading, check.isEmpty ? "" : "Verification: " + check, field("notes")].joinedNonEmpty("\n")
        if field("notes").utf8.contains(0) {
            warn("notes", CommonStrings.unsupported)
        } else if notes.unicodeScalars.count > 4000 {
            warn("notes", ReportStrings.notesLimit)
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
