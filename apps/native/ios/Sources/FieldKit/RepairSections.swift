import Foundation

enum RepairSection: String, CaseIterable {
    case codes, parts, gas

    var title: String {
        switch self {
        case .codes: return CommonStrings.faults
        case .parts: return ReportStrings.partsTitle
        case .gas: return UnitStrings.refrigerant
        }
    }

    var anchor: String { "section-" + rawValue }

    static func field(_ name: String) -> RepairSection? {
        if name == "pendingCode" { return .codes }
        if name == "parts" || name.range(of: #"^(part|qty|desc)[0-9]+\z"#, options: .regularExpression) != nil {
            return .parts
        }
        if name == "gas"
            || name.range(of: #"^(type|charged|recovered)[0-9]+\z"#, options: .regularExpression) != nil
        {
            return .gas
        }
        return nil
    }

    func summary(_ fields: [String: String], _ issues: [ReportWarning], suggested: Bool = false) -> String {
        let errors = issues.filter { Self.field($0.field) == self }.count
        if errors > 0 { return ReportStrings.checkFields(errors) }
        func short(_ description: String, _ fallback: String) -> String {
            let compact = singleLine(description)
            return (1...24).contains(compact.unicodeScalars.count) ? compact : fallback
        }
        switch self {
        case .codes:
            let entry = ReportCodes(fields)
            if entry.warning != nil { return ReportStrings.checkCodes }
            guard let code = entry.values.first else { return ReportStrings.none }
            return entry.values.count == 1
                ? short(code, ReportStrings.oneCode) : ReportStrings.codes(entry.values.count)
        case .parts:
            let parts = SupplyRows(fields).parts
            guard let index = parts.first else { return suggested ? ReportStrings.suggestions : ReportStrings.none }
            guard parts.count == 1 else { return ReportStrings.parts(parts.count) }
            let number = fields["part\(index)", default: ""].trimmed
            if number.isEmpty { return ReportStrings.missingNumber }
            return short(
                [fields["qty\(index)", default: ""].trimmed, number].joinedNonEmpty(" × "), ReportStrings.onePart)
        case .gas:
            let gas = SupplyRows(fields).gas
            guard let index = gas.first else { return ReportStrings.none }
            guard gas.count == 1 else { return ReportStrings.entries(gas.count) }
            let type = fields["type\(index)", default: ""].trimmed
            return type.isEmpty ? ReportStrings.missingType : short(type, ReportStrings.oneEntry)
        }
    }
}

// UI state is local to one open form. Keep explicit choices through typing,
// and only reopen a closed section when the technician tries to save again.
struct RepairSections {
    private var choices: [RepairSection: Bool] = [:]

    func open(_ section: RepairSection, _ fields: [String: String]) -> Bool {
        choices[section] ?? (section == .codes && !fields["pendingCode", default: ""].trimmed.isEmpty)
    }

    func toggle(_ section: RepairSection, _ fields: [String: String]) -> Self {
        var next = self
        next.choices[section] = !open(section, fields)
        return next
    }

    func showing(_ section: RepairSection) -> Self {
        var next = self
        next.choices[section] = true
        return next
    }

    func revealing(_ issues: [ReportWarning]) -> Self {
        issues.compactMap { RepairSection.field($0.field) }.reduce(self) { $0.showing($1) }
    }
}
