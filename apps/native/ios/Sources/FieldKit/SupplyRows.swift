import Foundation

struct ReportWarning: Equatable {
    let field: String
    let message: String
}

/// The draft stores the next unused index. A removed row frees a place
/// without moving another input, its pending edit or its validation message.
struct SupplyRows {
    private static let partLimit = 30
    private static let gasLimit = 5
    private let fields: [String: String]
    private let nextPart: Int?
    private let nextGas: Int?
    let parts: [Int]
    let gas: [Int]

    init(_ fields: [String: String]) {
        self.fields = fields
        func count(_ key: String, limit: Int, columns: [String]) -> Int? {
            let raw = fields[key, default: ""].trimmed
            // Empty inputs may be absent. Every removed row needs at least one stored flag.
            guard let value = Int(raw.isEmpty ? "0" : raw), (0...(limit + fields.count)).contains(value) else {
                return nil
            }
            // A partial draft must never let an append overwrite a saved entry.
            for name in fields.keys {
                if let column = columns.first(where: { name.hasPrefix($0) }),
                    let index = Int(name.dropFirst(column.count)), index >= value
                {
                    return nil
                }
            }
            return value
        }
        nextPart = count("parts", limit: Self.partLimit, columns: ["part", "desc", "qty", "removePart"])
        nextGas = count("gas", limit: Self.gasLimit, columns: ["type", "recovered", "charged", "removeGas"])
        parts = (0..<(nextPart ?? 0)).filter { fields["removePart\($0)"]?.trimmed != "yes" }
        gas = (0..<(nextGas ?? 0)).filter { fields["removeGas\($0)"]?.trimmed != "yes" }
    }

    // A reviewed draft may contain partial numbers, but every detail must
    // belong to a known field and an allocated row.
    var reviewableManualDraft: Bool {
        guard let nextPart, let nextGas, parts.count <= Self.partLimit, gas.count <= Self.gasLimit else {
            return false
        }
        var known: Set<String> = [
            "_fixCount", "_evidence", "symptom", "root_cause", "action", "notes", "codes", "pendingCode", "parts",
            "gas", "result", "restored", "unverified", "_previousVerification",
        ]
        for i in 0..<nextPart {
            for name in ["part", "qty", "desc", "removePart"] { known.insert(name + String(i)) }
        }
        for i in 0..<nextGas {
            for name in ["type", "charged", "recovered", "removeGas"] { known.insert(name + String(i)) }
        }
        return fields.allSatisfy { name, value in
            known.contains(name) || (["proposal", "accepted"].contains(name) && value.isEmpty)
        }
    }
    var canAddPart: Bool { nextPart != nil && parts.count < Self.partLimit }
    var canAddGas: Bool { nextGas != nil && gas.count < Self.gasLimit }

    /// Apply just these changes to the latest draft. Suggested quantities
    /// cannot serve as evidence of what the technician actually used.
    func addPart(_ suggestion: Record? = nil) -> [String: String] {
        guard canAddPart, let i = nextPart else { return [:] }
        return [
            "parts": String(i + 1), "part\(i)": suggestion?.str("part_number") ?? "",
            "desc\(i)": suggestion?.str("description") ?? "", "qty\(i)": suggestion == nil ? "1" : "",
        ]
    }

    func addGas(_ unitType: String? = nil) -> [String: String] {
        guard canAddGas, let i = nextGas else { return [:] }
        return ["gas": String(i + 1), "type\(i)": unitType ?? "", "recovered\(i)": "0", "charged\(i)": "0"]
    }

    /// Save checks every field. While typing only update warnings from that save.
    func warnings(_ submitted: [ReportWarning]? = nil) -> [ReportWarning] {
        if submitted?.isEmpty == true { return [] }
        let prior = submitted.map { Set($0.map(\.field)) }
        var issues: [ReportWarning] = []
        func value(_ field: String) -> String { fields[field, default: ""].trimmed }
        func warn(_ field: String, _ message: String) {
            if prior?.contains(field) != false { issues.append(ReportWarning(field: field, message: message)) }
        }
        @discardableResult func checkAmount(_ field: String, part: Bool = false) -> Double? {
            let raw = value(field)
            let number = amount(raw)
            if raw.isEmpty {
                warn(field, part ? "Enter a quantity." : "Enter an amount or 0.")
            } else if raw.hasPrefix("-") || (part && number == 0) {
                warn(field, part ? "Use at least 0.01." : "Use at least 0.")
            } else if let number {
                if number <= (part ? 99_999_999.99 : 999_999.99) { return number }
                warn(field, part ? "Maximum 99,999,999.99." : "Maximum 999,999.99 lb.")
            } else {
                warn(field, "Use up to 2 decimal places.")
            }
            return nil
        }
        if nextPart == nil {
            warn("parts", "Check the number of parts in this draft.")
        } else if parts.count > Self.partLimit {
            warn("parts", "Use up to 30 parts.")
        }
        for i in parts {
            let number = value("part\(i)")
            let description = value("desc\(i)")
            if number.isEmpty {
                warn("part\(i)", "Enter a part number or remove this part.")
            } else if number.utf8.contains(0) {
                warn("part\(i)", "Re-enter the part number.")
            } else if number.unicodeScalars.count > 60 {
                warn("part\(i)", "Use at most 60 characters for the part number.")
            }
            if description.utf8.contains(0) {
                warn("desc\(i)", "Re-enter the description.")
            } else if description.unicodeScalars.count > 200 {
                warn("desc\(i)", "Use at most 200 characters for the description.")
            }
            checkAmount("qty\(i)", part: true)
        }
        if nextGas == nil {
            warn("gas", "Check the number of refrigerant entries in this draft.")
        } else if gas.count > Self.gasLimit {
            warn("gas", "Use up to 5 refrigerant entries.")
        }
        for i in gas {
            let type = value("type\(i)").uppercased()
            if type.utf8.count > 20 || type.range(of: #"^R-?[0-9A-Z]+$"#, options: .regularExpression) == nil {
                warn("type\(i)", "Enter the type, for example R-410A.")
            }
            let recovered = checkAmount("recovered\(i)")
            let charged = checkAmount("charged\(i)")
            if recovered == 0 && charged == 0 { warn("charged\(i)", "Enter lb recovered or charged.") }
        }
        return issues
    }
}
