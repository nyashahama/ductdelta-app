package com.ductdelta.mobile

data class ReportWarning(val field: String, val message: String)

// The draft counts allocated rows, including removals. Keep the original
// field IDs so a pending edit or warning can never move to a new entry.
class SupplyRows(private val fields: Map<String, String>) {
    private companion object {
        const val PART_LIMIT = 30
        const val GAS_LIMIT = 5
        val partKey = Regex("""(?:part|desc|qty|removePart)([0-9]+)""")
        val gasKey = Regex("""(?:type|recovered|charged|removeGas)([0-9]+)""")
        val refrigerant = Regex("R-?[0-9A-Z]+")
    }

    private fun value(key: String) = fields[key].orEmpty().trim()

    private fun nextIndex(key: String, limit: Int, column: Regex): Int? {
        val count = value(key).ifEmpty { "0" }.toIntOrNull() ?: return null
        // Empty inputs may be absent, but each removed row needs a stored flag.
        if (count !in 0..(limit + fields.size)) return null
        // Never overwrite an existing entry when reading a partial draft.
        for (name in fields.keys) {
            val match = column.matchEntire(name) ?: continue
            val index = match.groupValues[1].toIntOrNull() ?: return null
            if (index >= count) return null
        }
        return count
    }

    private val nextPart = nextIndex("parts", PART_LIMIT, partKey)
    private val nextGas = nextIndex("gas", GAS_LIMIT, gasKey)
    val parts = (0 until (nextPart ?: 0)).filterNot { value("removePart$it") == "yes" }
    val gas = (0 until (nextGas ?: 0)).filterNot { value("removeGas$it") == "yes" }
    // Incomplete values are safe to preserve. Hidden or unallocated rows
    // must stay with the original unit until reviewed separately.
    val reviewableManualDraft: Boolean
        get() {
            if (
                nextPart == null ||
                    nextGas == null ||
                    parts.size > PART_LIMIT ||
                    gas.size > GAS_LIMIT
            )
                return false
            val known =
                mutableSetOf(
                    "_fixCount",
                    "_evidence",
                    "symptom",
                    "root_cause",
                    "action",
                    "notes",
                    "codes",
                    "pendingCode",
                    "parts",
                    "gas",
                    "result",
                    "restored",
                    "unverified",
                    "_previousVerification",
                )
            for (i in 0 until nextPart) for (name in
                listOf("part", "qty", "desc", "removePart")) known.add(name + i)
            for (i in 0 until nextGas) for (name in
                listOf("type", "charged", "recovered", "removeGas")) known.add(name + i)
            return fields.all { (name, value) ->
                name in known || (name == "proposal" || name == "accepted") && value.isEmpty()
            }
        }

    val canAddPart = nextPart != null && parts.size < PART_LIMIT
    val canAddGas = nextGas != null && gas.size < GAS_LIMIT

    // Return only the new fields for the caller to merge into the live draft.
    fun addPart(suggestion: Record? = null): Map<String, String> {
        val i = nextPart?.takeIf { canAddPart } ?: return emptyMap()
        return mapOf(
            "parts" to (i + 1).toString(),
            "part$i" to suggestion?.str("part_number").orEmpty(),
            "desc$i" to suggestion?.str("description").orEmpty(),
            "qty$i" to if (suggestion == null) "1" else "",
        )
    }

    fun addGas(unitType: String? = null): Map<String, String> {
        val i = nextGas?.takeIf { canAddGas } ?: return emptyMap()
        return mapOf(
            "gas" to (i + 1).toString(),
            "type$i" to unitType.orEmpty(),
            "recovered$i" to "0",
            "charged$i" to "0",
        )
    }

    // Pass the submitted warnings during edits. Only another save can
    // introduce a warning for a field that was not flagged on the last save.
    fun warnings(submitted: List<ReportWarning>? = null): List<ReportWarning> = buildList {
        val prior = submitted?.mapTo(mutableSetOf()) { it.field }
        if (prior?.isEmpty() == true) return@buildList
        fun warn(field: String, message: String) {
            if (prior == null || field in prior) add(ReportWarning(field, message))
        }
        fun checkAmount(field: String, part: Boolean = false): Double? {
            val text = value(field)
            val number = amount(text)
            when {
                text.isEmpty() ->
                    warn(field, if (part) "Enter a quantity." else "Enter an amount or 0.")
                text.startsWith('-') || (part && number == 0.0) ->
                    warn(field, if (part) "Use at least 0.01." else "Use at least 0.")
                number == null -> warn(field, "Use up to 2 decimal places.")
                number > (if (part) 99_999_999.99 else 999_999.99) ->
                    warn(field, if (part) "Maximum 99,999,999.99." else "Maximum 999,999.99 lb.")
                else -> return number
            }
            return null
        }
        if (nextPart == null) warn("parts", "Check the number of parts in this draft.")
        else if (parts.size > PART_LIMIT) warn("parts", "Use up to 30 parts.")
        for (i in parts) {
            val number = value("part$i")
            val description = value("desc$i")
            when {
                number.isEmpty() -> warn("part$i", "Enter a part number or remove this part.")
                '\u0000' in number -> warn("part$i", "Re-enter the part number.")
                number.codePointCount(0, number.length) > 60 ->
                    warn("part$i", "Use at most 60 characters for the part number.")
            }
            when {
                '\u0000' in description -> warn("desc$i", "Re-enter the description.")
                description.codePointCount(0, description.length) > 200 ->
                    warn("desc$i", "Use at most 200 characters for the description.")
            }
            checkAmount("qty$i", part = true)
        }
        if (nextGas == null) warn("gas", "Check the number of refrigerant entries in this draft.")
        else if (gas.size > GAS_LIMIT) warn("gas", "Use up to 5 refrigerant entries.")
        for (i in gas) {
            val type = value("type$i").uppercase()
            if (type.length > 20 || !refrigerant.matches(type))
                warn("type$i", "Enter the type, for example R-410A.")
            val recovered = checkAmount("recovered$i")
            val charged = checkAmount("charged$i")
            if (recovered == 0.0 && charged == 0.0)
                warn("charged$i", "Enter lb recovered or charged.")
        }
    }
}
