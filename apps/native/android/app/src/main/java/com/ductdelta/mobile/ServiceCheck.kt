package com.ductdelta.mobile

import java.math.BigDecimal

private val failed =
    setOf(
        "no test",
        "no test possible",
        "no test performed",
        "no test done",
        "test failed",
        "final test failed",
        "verification failed",
        "test did not pass",
        "test unsuccessful",
    )
private const val subject = "(?:service|repair|unit|system|operation|heating|cooling|it)"
private val unable =
    Regex(
        "^(?:(?:i|we) )?(?:unable to|not able to|cannot|can not|could not|did not|can['’]t|couldn['’]t|didn['’]t) (?:test|verify|check)(?: (?:the )?$subject)?$"
    )
private val negative =
    Regex(
        "^(?:(?:the )?$subject )?(?:(?:is |was )?(?:still )?not|(?:still )?(?:isn|wasn)['’]t|has(?: not|n['’]t) been) (?:tested|verified|checked|restored|working|heating|cooling)$"
    )

// Later team notes may describe an earlier visit. Only the evidence at the
// start of the report can support a claim that service was working.
fun verificationAllowed(result: String, text: String, measured: Boolean = false): Boolean {
    val clean = singleLine(text).lowercase()
    if (clean.isEmpty()) return measured && result == "restored"
    if (clean.none { it.isLetterOrDigit() } || clean.trim('.', ' ') in listOf("n/a", "n.a"))
        return false
    if (result == "unverified") return true
    return result == "restored" &&
        clean.split(Regex("[.!?:;,()–—-]")).none { sentence ->
            val clause = sentence.substringBefore(" because ").substringBefore(" due to ").trim()
            clause in failed || unable.matches(clause) || negative.matches(clause)
        }
}

fun singleLine(text: String) = text.trim().replace(Regex("""[\s\p{Z}\u0085]+"""), " ")

fun amount(input: String): Double? {
    val text = input.replace(',', '.')
    if (!text.matches(Regex("""(?:[0-9]+(?:\.[0-9]{1,2})?|\.[0-9]{1,2})"""))) return null
    return text.toDoubleOrNull()?.takeIf { it.isFinite() }
}

fun plainNumber(value: Double) =
    if (value.isFinite()) BigDecimal.valueOf(value).stripTrailingZeros().toPlainString() else ""

fun Record.decimalText(key: String) =
    (opt(key) as? Number)?.toDouble()?.let(::plainNumber).orEmpty()

class RepairEvidence(val card: Record, val unit: String, val spec: UnitSpec, val before: Double) {
    val title
        get() = card.str("title")

    private fun prefix(legacy: Boolean): String {
        val step =
            if (legacy) card.int("seq").toString()
            else card.int("step").toString() + ", ref " + card.int("seq")
        return "Repair check (step $step): " + plainNumber(before) + " " + spec.label + " before, "
    }

    private val suffix
        get() = " " + spec.label + " after."

    fun read(notes: String): Double? {
        val line = notes.substringBefore('\n')
        val head =
            listOf(prefix(false), prefix(true)).firstOrNull { line.startsWith(it) } ?: return null
        if (!line.endsWith(suffix) || line.length <= head.length + suffix.length) return null
        return spec.parse(line.removePrefix(head).removeSuffix(suffix))
    }

    fun line(after: Double, original: String = "") =
        if (read(original) == after) original.substringBefore('\n')
        else prefix(false) + plainNumber(after) + suffix

    val identity
        get() = prefix(false)
}

fun repairReading(session: Record, specs: Map<String, UnitSpec>): RepairEvidence? {
    if (missingStep(session)) return null
    val events = session.reviewableEvents() ?: return null
    val response = events.lastOrNull { it.str("kind") == "reading" } ?: return null
    val corrected =
        events.lastOrNull {
            it.str("kind") == "correction" &&
                it.obj("payload").int("corrects_seq") == response.int("seq")
        }
    val reading = corrected?.obj("payload")?.obj("replacement") ?: response.obj("payload")
    val cardID = reading.int("for_card_seq")
    if (
        response.flag("pending") ||
            corrected?.flag("pending") == true ||
            (corrected != null && corrected.int("seq") <= response.int("seq")) ||
            cardID != response.obj("payload").int("for_card_seq") ||
            cardID >= response.int("seq")
    )
        return null
    val source = events.firstOrNull { it.int("seq") == cardID } ?: return null
    val card = reviewedCard(source) ?: return null
    if (card.str("kind") != "test") return null
    val quantity = reading.obj("quantity")
    val unit = quantity.str("unit")
    val spec = specs[unit] ?: return null
    val number = (quantity.opt("value") as? Number)?.toDouble() ?: return null
    if (
        spec.parse(plainNumber(number)) == null ||
            convertReading(number, unit, card.obj("expected").str("unit")) == null
    )
        return null
    return RepairEvidence(card, unit, spec, number)
}

data class ServiceCheck(val after: Double?, val verification: String, val notes: String)

fun serviceCheck(notes: String, evidence: RepairEvidence?): ServiceCheck {
    val lines = notes.split('\n').toMutableList()
    val after = evidence?.read(notes)
    if (after != null) lines.removeAt(0)
    val verification =
        if (lines.firstOrNull()?.startsWith("Verification: ") == true)
            lines.removeAt(0).removePrefix("Verification: ")
        else ""
    return ServiceCheck(after, verification, lines.joinToString("\n"))
}

fun confirmedResult(report: Record, evidence: RepairEvidence? = null): String {
    val selection = report.str("service_result")
    val check = serviceCheck(report.str("notes"), evidence)
    if (
        selection == "restored" &&
            !verificationAllowed(selection, check.verification, check.after != null)
    )
        return ""
    return selection
}

fun customerReport(report: Record, evidence: RepairEvidence? = null): String {
    val work = OfficeStrings.work(report.str("action"))
    return work +
        when (confirmedResult(report, evidence)) {
            "restored" -> "\n" + OfficeStrings.working
            "unverified" -> "\n" + OfficeStrings.unverified
            else -> ""
        }
}
