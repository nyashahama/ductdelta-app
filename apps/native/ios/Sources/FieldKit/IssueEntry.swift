import Foundation

/// A missing value is an untouched form. An empty value is an explicit edit.
struct IssueEntry {
    let reported: String
    let text: String

    init(_ fault: String, _ entered: String?) {
        reported = fault.trimmed
        text = entered ?? reported
    }

    var symptom: String { text.trimmed }
    var changed: Bool { symptom != reported }
    var canRestore: Bool { changed && !reported.isEmpty }
    var needsConfirmation: Bool { canRestore && !symptom.isEmpty }
    var prompt: String {
        "Replace your text with the issue from the work order?\n\n" + visitSymptomPreview(reported)
    }
}

extension FieldModel {
    var issueEntry: IssueEntry { IssueEntry(record.str("reported_fault"), fields["symptom"]) }
}
