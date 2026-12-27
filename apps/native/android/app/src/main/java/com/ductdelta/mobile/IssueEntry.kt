package com.ductdelta.mobile

// A missing value is an untouched form. An empty value is an explicit edit.
class IssueEntry(fault: String, entered: String?) {
    val reported = fault.trim()
    val text = entered ?: reported
    val symptom = text.trim()
    val changed = symptom != reported
    val canRestore = changed && reported.isNotEmpty()
    val needsConfirmation = canRestore && symptom.isNotEmpty()
    val prompt: String
        get() =
            "Replace your text with the issue from the work order?\n\n" +
                visitSymptomPreview(reported)
}

val FieldModel.issueEntry
    get() = IssueEntry(record.str("reported_fault"), fields["symptom"])
