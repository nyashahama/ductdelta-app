import Foundation

// Use UnitSpec's input syntax. The saved reading is already in bounds for
// its unit, so a numerically equal reading is in bounds too.
private func editReading(_ text: String) -> Double? {
    let input = text.replacingOccurrences(of: ",", with: ".")
    guard input.filter(\.isNumber).count <= 15,
        input.range(of: #"^-?([0-9]+\.?[0-9]*|\.[0-9]+)$"#, options: .regularExpression) != nil
    else { return nil }
    return Double(input)
}

/// Compare the values reportBody sends, leaving draft and retry metadata out.
func changedReportEdits(_ original: [String: String], _ fields: [String: String]) -> Bool {
    if original == fields { return false }
    func saved(_ key: String) -> String { original[key, default: ""].trimmed }
    func edited(_ key: String) -> String { fields[key, default: ""].trimmed }
    let result = saved("result")
    guard ["root_cause", "action", "notes", "result"].allSatisfy({ saved($0) == edited($0) }),
        singleLine(saved(result)) == singleLine(edited(result)),
        ReportCodes(original).values == ReportCodes(fields).values
    else { return true }
    if saved("after") != edited("after") {
        guard let reading = editReading(saved("after")), reading == editReading(edited("after")) else {
            return true
        }
    }

    let before = SupplyRows(original)
    let after = SupplyRows(fields)
    guard before.parts.count == after.parts.count, before.gas.count == after.gas.count else { return true }
    // A malformed counter can hide a row. Incomplete quantities must also
    // stay available for correction even when their numeric fallback matches.
    if !after.warnings().isEmpty || !before.warnings().isEmpty {
        return original.filter { !$0.key.hasPrefix("_") } != fields.filter { !$0.key.hasPrefix("_") }
    }
    for (i, j) in zip(before.parts, after.parts) {
        if saved("part\(i)") != edited("part\(j)") || saved("desc\(i)") != edited("desc\(j)")
            || amount(saved("qty\(i)")) != amount(edited("qty\(j)"))
        {
            return true
        }
    }
    for (i, j) in zip(before.gas, after.gas) {
        if saved("type\(i)").uppercased() != edited("type\(j)").uppercased()
            || amount(saved("charged\(i)")) != amount(edited("charged\(j)"))
            || amount(saved("recovered\(i)")) != amount(edited("recovered\(j)"))
        {
            return true
        }
    }
    return false
}
