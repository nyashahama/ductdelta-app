package com.ductdelta.mobile

import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

typealias Record = JSONObject

fun json(text: String) = JSONObject(text)

fun obj(vararg fields: Pair<String, Any?>) =
    JSONObject().also { result ->
        for ((name, value) in fields) if (value != null) result.put(name, value)
    }

fun Record.str(key: String): String = opt(key) as? String ?: ""

fun Record.int(key: String): Int {
    val number = opt(key) as? Number ?: return 0
    return number.toInt().takeIf { it.toDouble() == number.toDouble() } ?: 0
}

fun Record.flag(key: String) = opt(key) == true

fun Record.obj(key: String) = optJSONObject(key) ?: JSONObject()

fun Record.rows(key: String): List<Record> {
    val data = optJSONArray(key) ?: return emptyList()
    return (0 until data.length()).mapNotNull { data.optJSONObject(it) }
}

fun Record.strings(key: String): List<String> {
    val data = optJSONArray(key) ?: return emptyList()
    return (0 until data.length()).mapNotNull { data.opt(it) as? String }
}

val Record.id
    get() = str("id")
val Record.equipment
    get() = joined(str("manufacturer_text"), str("model_text"), str("serial"))

fun joined(vararg parts: String) = parts.filter { it.isNotBlank() }.joinToString(" · ")

fun Record.adding(other: Record) =
    json(toString()).also { result -> other.keys().forEach { result.put(it, other.get(it)) } }

fun uuid7(): String {
    val random = UUID.randomUUID()
    return UUID(
            (System.currentTimeMillis() shl 16) or 0x7000 or (random.mostSignificantBits and 0xfff),
            random.leastSignificantBits,
        )
        .toString()
}

fun safetyStop(event: Record): Boolean {
    val p = event.obj("payload")
    return (event.str("kind") == "skip" && p.str("reason") == "unsafe") ||
        (event.str("kind") == "feedback" && p.str("reason") == "unsafe_suggestion") ||
        p.obj("validation").flag("technician_stopped")
}

// Card review also runs during recovery, before a field model exists.
// CardReviewTests checks the endpoints against every entry in shared/units.json.
private val targetLimits =
    mapOf(
        "VAC" to 0.0..15000.0,
        "VDC" to -1500.0..1500.0,
        "A" to 0.0..5000.0,
        "ohm" to 0.0..1_000_000_000_000.0,
        "uF" to 0.0..100000.0,
        "psig" to -14.7..3000.0,
        "kPa" to -101.3..20700.0,
        "inWC" to -400.0..1000.0,
        "Pa" to -100000.0..250000.0,
        "degF" to -459.67..2500.0,
        "degC" to -273.15..1370.0,
        "RPM" to 0.0..50000.0,
        "percent" to -10.0..150.0,
        "Hz" to 0.0..10000.0,
    )
internal val measurementUnits = targetLimits.keys

private fun String.validCardText(limit: Int, allowEmpty: Boolean = false) =
    (allowEmpty || isNotBlank()) && '\u0000' !in this && codePointCount(0, length) <= limit

private fun Record.validText(key: String, limit: Int, allowEmpty: Boolean = false) =
    (opt(key) as? String)?.validCardText(limit, allowEmpty) == true

private fun Record.probability(key: String) =
    (opt(key) as? Number)?.toDouble()?.let { it in 0.0..1.0 } == true

private fun Record.validParts(refs: List<Record>): Boolean {
    val parts = rows("parts")
    if (!validList("parts", parts.size) || parts.size > 10) return false
    return parts.all { part ->
        if (!part.validText("part_number", 60) || !part.validText("description", 200, allowEmpty = true))
            return false
        // Match domain.citesPart. A past repair or a different revision
        // in the same manual cannot support this part number.
        val number = part.str("part_number")
        if (number != number.trim()) return false
        val space = """\s\p{Z}\u0085"""
        val pattern =
            Regex("""(?:\A|[$space(\[,;:"'])${Regex.escape(number)}(?:\z|[$space)\],;:"'!?]|\.(?: |\z))""")
        refs.any { it.str("source") == "page" && pattern.containsMatchIn(it.str("claim")) }
    }
}

private fun Record.validList(key: String, count: Int) =
    !has(key) || optJSONArray(key)?.length() == count

fun reviewedCard(event: Record): Record? {
    val p = event.obj("payload")
    val seq = event.int("seq")
    val step = p.int("step_number")
    val card = p.obj("card")
    val v = p.obj("validation")
    if (
        event.str("kind") != "step_card" ||
            (p.has("v") && p.int("v") != 1) ||
            p.int("for_seq") !in 1 until seq ||
            step !in 1..40 ||
            !v.flag("evidence_reviewed") ||
            v.opt("unverified_claims") != false ||
            v.opt("escalation") != false ||
            (v.has("technician_stopped") && v.opt("technician_stopped") != false)
    )
        return null
    val refs = card.rows("citations")
    val kind = card.str("kind")
    if (
        !card.validText("title", 120) ||
            !card.validText("instruction", 1500) ||
            card.optJSONArray("citations")?.length() != refs.size ||
            refs.size > 8 ||
            (kind != "ask" && refs.isEmpty()) ||
            refs.any {
                !it.flag("verified") ||
                    it.str("source") !in listOf("page", "fix_record") ||
                    !it.id.matches(Regex("[A-Za-z0-9_-]{1,100}")) ||
                    !it.validText("claim", 300)
            }
    )
        return null
    val notes = card.strings("safety")
    val choices = card.strings("choices")
    val hypotheses = card.rows("hypotheses")
    if (
        !card.validList("safety", notes.size) ||
            notes.size > 5 ||
            notes.any { !it.validCardText(400) } ||
            !card.validList("choices", choices.size) ||
            choices.size > 6 ||
            choices.distinct().size != choices.size ||
            choices.any { !it.validCardText(200) } ||
            (kind == "ask" && choices.size == 1) ||
            !card.validList("hypotheses", hypotheses.size) ||
            hypotheses.size > 5 ||
            hypotheses.any {
                !it.validText("cause", 200) || !it.probability("likelihood")
            }
    )
        return null
    if ((kind == "test") != card.has("expected") || (kind == "conclude") != card.has("conclusion"))
        return null
    when (kind) {
        "test" -> {
            val expected = card.obj("expected")
            val value = (expected.opt("value") as? Number)?.toDouble() ?: return null
            val source = expected.str("unit")
            val limits = targetLimits[source] ?: return null
            val metric = preferredUnit(source, "metric")
            val imperial = preferredUnit(source, "imperial")
            if (
                choices.isNotEmpty() ||
                    value !in limits ||
                    meterScale(expected, metric, null) == null ||
                    (imperial != metric && meterScale(expected, imperial, null) == null)
            )
                return null
        }
        "conclude" -> {
            val result = card.obj("conclusion")
            if (
                choices.isNotEmpty() ||
                    !result.validText("cause", 500) ||
                    !result.validText("action", 2000) ||
                    !result.probability("confidence") ||
                    !result.validParts(refs)
            )
                return null
        }
        "inspect",
        "ask" -> Unit
        else -> return null
    }
    return card.adding(obj("seq" to seq, "step" to step))
}

// An earlier check cannot reappear while later evidence is waiting for review.
fun currentCard(session: Record): Record? {
    val events = session.rows("events")
    if (
        session.str("status") !in listOf("active", "concluded") ||
            events.any(::safetyStop) ||
            events.size != session.optJSONArray("events")?.length()
    )
        return null
    var current: Record? = null
    var previous = 0
    var trigger = 0
    for (event in events) {
        val seq = event.int("seq")
        if (seq <= previous) return null
        previous = seq
        val p = event.obj("payload")
        when (event.str("kind")) {
            "step_card" -> current = event.takeIf { p.int("for_seq") == trigger }
            "note" -> Unit
            "audio" -> Unit
            "photo",
            "transcript",
            "feedback" ->
                if (triggersCheck(event, events)) {
                    current = null
                    trigger = seq
                }
            else -> {
                current = null
                trigger = if (triggersCheck(event, events)) seq else 0
            }
        }
    }
    return current?.let(::reviewedCard)?.takeIf { it.int("step") >= session.int("step_count") }
}

class UnitSpec(data: Record) {
    val label = data.str("label")
    val dimension = data.str("dimension")

    private fun range(array: JSONArray) = array.getDouble(0)..array.getDouble(1)

    val normal = range(data.getJSONArray("normal"))
    val hard = range(data.getJSONArray("hard"))

    fun parse(text: String): Double? = decimalValue(text)?.takeIf { it in hard }

    internal fun decimalValue(text: String): Double? {
        val input = text.replace(',', '.')
        if (
            input.count { it.isDigit() } > 15 ||
                !input.matches(Regex("""-?([0-9]+\.?[0-9]*|\.[0-9]+)"""))
        )
            return null
        return input.toDoubleOrNull()
    }
}
