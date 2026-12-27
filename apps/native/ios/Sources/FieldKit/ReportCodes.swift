import Foundation

/// Keep the draft's comma-separated codes and the unfinished input separate.
/// Add and Save use the same list, including the last code still being typed.
struct ReportCodes {
    let codes: [String]
    let values: [String]
    let warning: String?
    let canAdd: Bool
    var entryLabel: String { codes.isEmpty ? "Code on display" : "Next code" }

    init(_ fields: [String: String]) {
        func parse(_ key: String) -> [String] {
            fields[key, default: ""].components(separatedBy: ",")
                .map { $0.trimmed.uppercased() }.filter { !$0.isEmpty }
        }
        codes = parse("codes")
        let pending = parse("pendingCode")
        // Preserve repeats in an earlier report. Only suppress new duplicates.
        var seen = Set(codes)
        values = codes + pending.filter { seen.insert($0).inserted }
        if values.count > 20 {
            warning = "Remove a code before adding another. You can save up to 20 fault codes."
        } else if values.contains(where: { $0.unicodeScalars.count > 40 }) {
            warning = "Use up to 40 characters per uppercase code."
        } else if values.contains(where: { $0.utf8.contains(0) }) {
            warning = "Re-enter the fault code."
        } else {
            warning = nil
        }
        canAdd = warning == nil && !pending.isEmpty
    }

    func add() -> [String: String] {
        guard canAdd else { return [:] }
        return ["codes": values.joined(separator: ", "), "pendingCode": ""]
    }

    func remove(_ index: Int) -> [String: String] {
        guard codes.indices.contains(index) else { return [:] }
        var remaining = codes
        remaining.remove(at: index)
        return ["codes": remaining.joined(separator: ", ")]
    }
}
