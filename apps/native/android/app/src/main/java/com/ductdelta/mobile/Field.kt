package com.ductdelta.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

typealias Record = JSONObject
fun json(text: String) = JSONObject(text)
fun obj(vararg fields: Pair<String, Any?>) = JSONObject().also { result ->
    for ((name, value) in fields) if (value != null) result.put(name, value)
}
fun Record.str(key: String): String = opt(key) as? String ?: ""
fun Record.int(key: String) = optInt(key, 0)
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
val Record.id get() = str("id")
val Record.equipment get() = joined(str("manufacturer_text"), str("model_text"), str("serial"))
fun joined(vararg parts: String) = parts.filter { it.isNotBlank() }.joinToString(" · ")
fun Record.adding(other: Record) = json(toString()).also { result ->
    other.keys().forEach { result.put(it, other.get(it)) }
}
fun uuid7(): String {
    val random = UUID.randomUUID()
    return UUID((System.currentTimeMillis() shl 16) or 0x7000 or
        (random.mostSignificantBits and 0xfff), random.leastSignificantBits).toString()
}

fun safetyStop(event: Record): Boolean {
    val p = event.obj("payload")
    return (event.str("kind") == "skip" && p.str("reason") == "unsafe") ||
        (event.str("kind") == "feedback" && p.str("reason") == "unsafe_suggestion") ||
        p.obj("validation").flag("technician_stopped")
}

// Never expose old instructions while waiting for a replacement or a safety review.
fun currentCard(session: Record): Record? {
    val events = session.rows("events").sortedBy { it.int("seq") }
    if (session.str("status") !in listOf("active","concluded") || events.any(::safetyStop)) return null
    var current: Record? = null
    for (event in events) {
        val p = event.obj("payload")
        when (event.str("kind")) {
            "step_card" -> {
                val card = p.obj("card")
                val validation = p.obj("validation")
                val references = card.rows("citations")
                val trusted = event.int("seq") > 0 && card.str("kind") in listOf("ask","test","inspect","conclude") &&
                    validation.flag("evidence_reviewed") && !validation.flag("unverified_claims") &&
                    !validation.flag("escalation") && card.optJSONArray("citations")?.length() == references.size &&
                    (card.str("kind") == "ask" || references.isNotEmpty()) && references.all { it.flag("verified") }
                current = if (trusted) card.adding(obj("seq" to event.int("seq"), "step" to p.int("step_number"))) else null
            }
            "note" -> Unit
            "audio", "photo", "transcript" -> if (p.int("for_card_seq") != 0) current = null
            "feedback" -> if (p.flag("request_alternative")) current = null
            else -> current = null
        }
    }
    return current
}

class UnitSpec(data: Record) {
    val label = data.str("label")
    val dimension = data.str("dimension")
    private fun range(array: JSONArray) = array.getDouble(0)..array.getDouble(1)
    val normal = range(data.getJSONArray("normal"))
    val hard = range(data.getJSONArray("hard"))
    fun parse(text: String): Double? {
        val input = text.replace(',', '.')
        if (input.count { it.isDigit() } > 15 || !input.matches(Regex("""-?([0-9]+\.?[0-9]*|\.[0-9]+)"""))) return null
        return input.toDoubleOrNull()?.takeIf { it in hard }
    }
}
