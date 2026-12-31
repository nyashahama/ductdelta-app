package com.ductdelta.mobile

import java.math.BigDecimal
import java.math.RoundingMode
import kotlin.math.abs
import kotlin.math.max

// Keep the same touch targets in the entry and correction screens, independent
// of JSON key order, the preferred system, and the selected unit.
fun meterUnits(source: String, specs: Map<String, UnitSpec>): Map<String, UnitSpec> {
    val dimension = specs[source]?.dimension?.takeIf { it.isNotBlank() } ?: return emptyMap()
    return specs.filterValues { it.dimension == dimension }.toSortedMap()
}

fun preferredUnit(unit: String, system: String): String =
    when (unit) {
        "degF",
        "degC" -> if (system == "metric") "degC" else "degF"
        "kPa",
        "psig" -> if (system == "metric") "kPa" else "psig"
        "Pa",
        "inWC" -> if (system == "metric") "Pa" else "inWC"
        else -> unit
    }

fun convertReading(value: Double, from: String, to: String): Double? {
    if (!value.isFinite()) return null
    if (from == to) return value
    return when (from to to) {
        "degF" to "degC" -> (value - 32) * 5 / 9
        "degC" to "degF" -> value * 9 / 5 + 32
        "psig" to "kPa" -> value * 6.894757293168
        "kPa" to "psig" -> value / 6.894757293168
        "inWC" to "Pa" -> value * 249.08891
        "Pa" to "inWC" -> value / 249.08891
        else -> null
    }
}

fun formatReading(value: Double): String {
    if (!value.isFinite()) return "—"
    val decimal = BigDecimal.valueOf(value)
    val rounded = decimal.setScale(3, RoundingMode.HALF_UP)
    return (if (rounded.signum() == 0) decimal else rounded).stripTrailingZeros().toPlainString()
}

internal data class MeterCorrection(val hint: String, val explanation: String)

internal fun UnitSpec.meterCorrection(raw: String, value: Double?): MeterCorrection? =
    if (value != null || raw.isEmpty() || raw == "-") null else invalidEntry(raw)

// Called after parse rejects an entry. An unusual but valid value has its own confirmation.
internal fun UnitSpec.invalidEntry(raw: String): MeterCorrection {
    if (raw.count(Char::isDigit) > 15)
        return MeterCorrection(ReadingStrings.deleteExtra, ReadingStrings.digitLimit)
    val message =
        if (decimalValue(raw) == null) ReadingStrings.decimalFormat
        else ReadingStrings.entryLimits(formatReading(hard.start), formatReading(hard.endInclusive), label)
    return MeterCorrection(ReadingStrings.checkValue, message)
}

fun pressMeterKey(text: String, key: Char): String =
    when {
        key == '±' -> if (text.startsWith("-")) text.drop(1) else "-$text"
        key == '.' ->
            if (text.contains('.')) text
            else if (text == "" || text == "-") text + "0." else "$text."
        key !in '0'..'9' || text.count { it.isDigit() } > 15 -> text
        text == "0" || text == "-0" -> text.dropLast(1) + key
        else -> text + key
    }

/** Return null when a full dial step would leave the meter's usable range. */
fun adjustReading(text: String, direction: Int, unit: String, spec: UnitSpec): String? {
    if ((direction != -1 && direction != 1) || spec.parse(text) == null) return null
    val value = text.replace(',', '.').toBigDecimalOrNull() ?: return null
    val step =
        when (unit) {
            "Pa" -> BigDecimal("5")
            "inWC" -> BigDecimal("0.01")
            else -> BigDecimal.ONE
        }
    val next = if (direction < 0) value - step else value + step
    return next.toPlainString().takeIf { spec.parse(it) != null }
}

enum class MeterVerdict { REFERENCE, WITHIN, OUTSIDE }

data class MeterScale(
    val target: Double,
    val tolerance: Double?,
    val reading: Double?,
    val outside: Boolean,
) {
    val verdict: MeterVerdict
        get() = when {
            reading == null || tolerance == null -> MeterVerdict.REFERENCE
            outside -> MeterVerdict.OUTSIDE
            else -> MeterVerdict.WITHIN
        }

    private val offset = tolerance ?: 0.0
    private val span = maxOf(offset * 2, abs(target) * 0.25, 0.001)
    val minimum = minOf(0.0, target - offset - span * 0.25, reading ?: target)
    val maximum = maxOf(0.0, target + offset + span, reading ?: target)

    fun position(value: Double): Float =
        ((value - minimum) / (maximum - minimum)).coerceIn(0.0, 1.0).toFloat()

    fun expected(label: String) =
        formatReading(target) + (tolerance?.let { " ± " + formatReading(it) } ?: "") + " $label"

    fun comparison(label: String): String {
        if (reading == null || tolerance == null) return ""
        if (!outside) return ReadingStrings.within
        val difference = max(0.0, abs(reading - target) - offset)
        val amount = if (difference < 0.0005) ReadingStrings.tiny else formatReading(difference)
        return if (reading > target) ReadingStrings.aboveRange(amount, label)
        else ReadingStrings.belowRange(amount, label)
    }
}

// Binary subtraction can move a reading across either end of a narrow band.
// Compare the same decimal values as the server, before display rounding.
private fun outsideTolerance(reading: Double, target: Double, tolerance: Double): Boolean {
    if (!reading.isFinite()) return true
    val gap = (BigDecimal.valueOf(reading) - BigDecimal.valueOf(target)).abs()
    return gap > BigDecimal.valueOf(tolerance) + BigDecimal("1e-9")
}

/** Compare on the original scale. An offset, unlike a temperature, has no zero-point shift. */
fun meterScale(expected: Record, unit: String, reading: Double?): MeterScale? {
    val source = expected.str("unit")
    val original = (expected.opt("value") as? Number)?.toDouble() ?: return null
    val target = convertReading(original, source, unit) ?: return null
    val originalTolerance = (expected.opt("tolerance") as? Number)?.toDouble()
    if (expected.has("tolerance") &&
        (originalTolerance == null || !originalTolerance.isFinite() || originalTolerance < 0)
    ) return null
    // Adding a narrow tolerance to a large target can erase it before subtraction.
    val tolerance =
        originalTolerance?.let { delta ->
            when (source to unit) {
                "degF" to "degC" -> delta * 5 / 9
                "degC" to "degF" -> delta * 9 / 5
                else -> convertReading(delta, source, unit)
            }
        }
    val measured = reading?.let { convertReading(it, unit, source) }
    val outside =
        measured != null &&
            originalTolerance != null &&
            outsideTolerance(measured, original, originalTolerance)
    // A finite offset can still overflow when converted or expanded into a dial.
    return MeterScale(target, tolerance, reading, outside).takeIf {
        (it.maximum - it.minimum).isFinite() && reading?.isFinite() != false
    }
}
