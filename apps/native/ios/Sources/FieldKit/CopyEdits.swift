import Foundation

// The editor and the saved comparison read the same fields. Rendering a
// conflict must never replace the live draft or reuse its verification.
func reportEditFields(_ report: Record, _ evidence: RepairEvidence? = nil) -> [String: String] {
    let check = serviceCheck(report.str("notes"), evidence)
    let result = report.str("service_result")
    let parts = report.rows("parts_used")
    let gas = report.rows("refrigerant")
    var form = [
        "result": result, "notes": check.notes, "codes": report.strings("fault_codes").joined(separator: ", "),
        "root_cause": report.str("root_cause"), "action": report.str("action"),
        "parts": String(parts.count), "gas": String(gas.count),
    ]
    if ["restored", "unverified"].contains(result) {
        form[result] = check.verification
    } else if !check.verification.isEmpty {
        form["_previousVerification"] = check.verification
    }
    if let after = check.after {
        form["after"] = plainNumber(after)
        form["confirmAfter"] = plainNumber(after)
    }
    for (i, part) in parts.enumerated() {
        form["part\(i)"] = part.str("part_number")
        form["desc\(i)"] = part.str("description")
        form["qty\(i)"] = part.number("quantity").map { plainNumber($0.doubleValue) }
    }
    for (i, item) in gas.enumerated() {
        form["type\(i)"] = item.str("refrigerant")
        form["charged\(i)"] = item.number("charged_lb").map { plainNumber($0.doubleValue) }
        form["recovered\(i)"] = item.number("recovered_lb").map { plainNumber($0.doubleValue) }
    }
    return form
}

func editSummary(_ fields: [String: String], _ evidence: RepairEvidence? = nil, earlier: Bool = false) -> String {
    repairSummary(fields, evidence, confirmed: nil, earlier: earlier)
}

func savedReportSummary(_ report: Record, _ evidence: RepairEvidence? = nil) -> String {
    repairSummary(reportEditFields(report, evidence), evidence, confirmed: confirmedResult(report, evidence))
}

// These are private comparison notes. Copy visible text before validation,
// including an unfinished code or decimal that Save would change or reject.
private func repairSummary(
    _ fields: [String: String], _ evidence: RepairEvidence?, confirmed: String?, earlier: Bool = false
) -> String {
    var sections = [confirmed == nil ? ReportStrings.unsaved : ReportStrings.saved]
    func value(_ key: String) -> String { fields[key] ?? "" }
    func add(_ label: String, _ text: String) {
        if !text.isEmpty { sections.append(label + "\n" + text) }
    }
    if earlier {
        sections = []
        add(ReportStrings.symptom, value("symptom"))
    }
    add(ReportStrings.cause, value("root_cause"))
    add(ReportStrings.work, value("action"))
    let after = value("after")
    if !after.isEmpty, let evidence {
        let unit = " " + evidence.spec.label
        add(ReportStrings.before, plainNumber(evidence.before) + unit)
        add(ReportStrings.after, after + unit)
    } else {
        add(ReportStrings.after, after)
    }
    let result = value("result")
    if let label = serviceResults.first(where: { $0.0 == (confirmed ?? result) })?.1 {
        add(ReportStrings.service, label)
    }
    switch result {
    case "restored": add(ReportStrings.verification, value("restored"))
    case "unverified": add(CommonStrings.reason, value("unverified"))
    default: if confirmed != nil { add(ReportStrings.previousCheck, value("_previousVerification")) }
    }
    if earlier {
        if result != "restored" { add(ReportStrings.draftCheck, value("restored")) }
        if result != "unverified" { add(ReportStrings.draftReason, value("unverified")) }
        add(ReportStrings.previousCheck, value("_previousVerification"))
    }
    add(CommonStrings.faults, value("codes"))
    add(ReportStrings.pendingFaults, value("pendingCode"))
    let rows = SupplyRows(fields)
    for (offset, i) in rows.parts.enumerated() {
        let qty = value("qty\(i)")
        add(
            ReportStrings.part(offset + 1),
            [value("part\(i)"), value("desc\(i)"), qty.isEmpty ? "" : ReportStrings.quantity(qty)].joinedNonEmpty())
    }
    for (offset, i) in rows.gas.enumerated() {
        let charged = value("charged\(i)")
        let recovered = value("recovered\(i)")
        add(
            ReportStrings.refrigerant(offset + 1),
            [
                value("type\(i)"), charged.isEmpty ? "" : ReportStrings.charged(charged),
                recovered.isEmpty ? "" : ReportStrings.recovered(recovered),
            ].joinedNonEmpty())
    }
    add(ReportStrings.privateNotes, value("notes"))
    return sections.joined(separator: "\n\n")
}
