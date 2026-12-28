enum OfficeStrings {
    static let notesTitle = "Office notes"
    static let unavailable = "The office summary is unavailable."
    static let earlier = "This report is from an earlier visit."
    static let reconnect = "Reconnect to confirm the customer update."
    static let unverifiedVisit = "Couldn’t confirm the current visit. Refresh the report before sharing."
    static let verifyFailed = "Couldn’t verify this report."
    static let savedChanged = "The saved report changed. Review it before copying."
    static let copiedEarlier = "Nothing copied. This is an earlier visit."
    static let copiedUnconfirmed = "Nothing copied. Couldn’t confirm this visit."
    static let changed = "The report changed. Review the update before copying."
    static let customerCopied = "Customer update copied"
    static let selectCustomer = "Select the update above to copy it."
    static let working = "Service was working when we checked it during this visit."
    static let unverified = "We were unable to verify service during this visit."

    static func unit(_ name: String, _ serial: String) -> String {
        "Unit: \(name) (S/N \(serial))"
    }

    static func notes(_ notes: String) -> String {
        "Notes: \(notes)"
    }

    static func symptom(_ value: String) -> String {
        "Symptom: \(value)"
    }

    static func codes(_ value: String) -> String {
        "Fault codes: \(value)"
    }

    static func cause(_ value: String) -> String {
        "Root cause: \(value)"
    }

    static func action(_ value: String) -> String {
        "Action taken: \(value)"
    }

    static func service(_ value: String) -> String {
        "Service at visit: \(value)"
    }

    static func parts(_ value: String) -> String {
        "Parts used: \(value)"
    }

    static func refrigerant(_ value: String) -> String {
        "Refrigerant: \(value)"
    }

    static func part(_ name: String, _ quantity: String) -> String {
        "\(name) x\(quantity)"
    }

    static func gas(_ name: String, _ recovered: String, _ charged: String) -> String {
        "\(name) recovered \(recovered) lb / charged \(charged) lb"
    }

    static func work(_ action: String) -> String {
        "Work performed: \(action)"
    }
}
