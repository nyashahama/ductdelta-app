package com.ductdelta.mobile

object CorrectionStrings {
    const val correct = "Correct last result"
    const val saved = "Saved result"
    const val changed = "The result changed. Your correction has not been sent."
    const val edit = "Your unsent edit"
    const val noChanges = "No changes entered."
    const val checkValue = "Check the value and unit."
    const val answer = "Correct answer"
    const val unusual = "Confirm unusual correction"
    const val save = "Save correction"
    const val back = "Back to visit"
    const val earlier = "Unsent correction · Earlier result"
    const val dismiss = "Dismiss unsent correction"
    const val saveFailed = "Couldn’t save this correction. Review the visit and your unsent edit."

    class Caption(private val title: String, private val value: String) {
        val inline get() = "$title · $value"
        val stacked get() = "$title\n$value"
    }

    fun lastReading(value: String, unit: String) = Caption("Last reading", "$value $unit")

    fun reading(unit: String) = "Correct reading ($unit)"

    fun confirm(value: String, unit: String) = "Save $value $unit outside the usual range?"

    fun lastAnswer(answer: String) = Caption("Last answer", answer)
}
