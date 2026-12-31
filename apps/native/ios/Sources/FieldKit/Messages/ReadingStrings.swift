enum ReadingStrings {
    static let keypad = "Return to keypad"
    static let unusual = "Outside the usual range. Check the meter and unit."
    static let unavailable = "The expected unit is unavailable. Return to the visit and check the step."
    static let empty = "No reading"
    static let enter = "Enter the meter value"
    static let above = "Above range"
    static let below = "Below range"
    static let high = "High"
    static let low = "Low"
    static let reference = "No tolerance given"
    static let within = "Within range"
    static let changeUnit = "Change unit"
    static let decrease = "Decrease reading"
    static let increase = "Increase reading"
    static let help = "Step help"
    static let delete = "Delete last digit"
    static let sign = "Change sign"
    static let decimal = "Decimal point"
    static let unusualTitle = "Confirm unusual reading"
    static let save = "Save reading"
    static let deleteExtra = "Delete extra digit"
    static let digitLimit = "Use at most 15 digits. Delete the extra digit before saving."
    static let checkValue = "Check value and unit"
    static let tiny = "Less than 0.001"
    static let before = "Before"
    static let after = "After"
    static let optional = "Optional follow-up reading"
    static let unusualFollowUp = "This reading is unusual. Check the value and unit."
    static let decimalFormat = "Use digits and at most one decimal point or comma."
    static let remove = "Remove reading"
    static let restore = "Restore reading"

    static func entryLimits(_ low: String, _ high: String, _ unit: String) -> String {
        "Entry limits are \(low) to \(high) \(unit)."
    }

    static func unusualQuestion(_ value: String, _ unit: String) -> String {
        "Record \(value) \(unit) outside the usual range?"
    }

    static func repairCheck(_ step: Int) -> String {
        "Step \(step) · Repair check"
    }

    static func afterRepair(_ unit: String) -> String {
        "After repair (\(unit))"
    }

    static func expected(_ range: String) -> String {
        "Expected \(range)"
    }

    static func aboveRange(_ amount: String, _ unit: String) -> String {
        "\(amount) \(unit) above range"
    }

    static func belowRange(_ amount: String, _ unit: String) -> String {
        "\(amount) \(unit) below range"
    }
}
