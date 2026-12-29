enum CorrectionStrings {
    static let correct = "Correct last result"
    static let saved = "Saved result"
    static let changed = "The result changed. Your correction has not been sent."
    static let edit = "Your unsent edit"
    static let noChanges = "No changes entered."
    static let checkValue = "Check the value and unit."
    static let answer = "Correct answer"
    static let unusual = "Confirm unusual correction"
    static let save = "Save correction"
    static let back = "Back to visit"
    static let earlier = "Unsent correction · Earlier result"
    static let dismiss = "Dismiss unsent correction"
    static let saveFailed = "Couldn’t save this correction. Review the visit and your unsent edit."

    static func lastReading(_ value: String, _ unit: String) -> String {
        "Last reading · \(value) \(unit)"
    }

    static func reading(_ unit: String) -> String {
        "Correct reading (\(unit))"
    }

    static func confirm(_ value: String, _ unit: String) -> String {
        "Save \(value) \(unit) outside the usual range?"
    }

    static func lastAnswer(_ answer: String) -> String {
        "Last answer · \(answer)"
    }
}
