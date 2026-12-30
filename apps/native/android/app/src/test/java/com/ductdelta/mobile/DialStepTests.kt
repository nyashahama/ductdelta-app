package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class DialStepTests {
    private val units = json(java.io.File("../../shared/units.json").readText())
    private val specs = units.keys().asSequence().associateWith { UnitSpec(units.obj(it)) }

    private fun step(text: String, direction: Int, unit: String) =
        adjustReading(text, direction, unit, specs.getValue(unit))

    @Test
    fun meterVerdictRequiresBothAValueAndATolerance() {
        val target = obj("value" to 10, "unit" to "degC")
        val range = target.adding(obj("tolerance" to 2))
        assertEquals(MeterVerdict.REFERENCE, meterScale(target, "degC", 10.0)?.verdict)
        assertEquals(MeterVerdict.REFERENCE, meterScale(range, "degC", null)?.verdict)
        assertEquals(MeterVerdict.WITHIN, meterScale(range, "degC", 12.0)?.verdict)
        assertEquals(MeterVerdict.OUTSIDE, meterScale(range, "degC", 7.0)?.verdict)
        assertEquals(MeterVerdict.OUTSIDE, meterScale(range, "degC", 14.0)?.verdict)
    }

    @Test
    fun resistanceToleranceIncludesTheEndsWithoutWideningTheBand() {
        fun verdict(target: Double, tolerance: Double, input: String): MeterVerdict {
            val expected = obj("value" to target, "unit" to "ohm", "tolerance" to tolerance)
            val reading = checkNotNull(specs.getValue("ohm").parse(input))
            return checkNotNull(meterScale(expected, "ohm", reading)).verdict
        }
        assertEquals(MeterVerdict.WITHIN, verdict(9_000_000.01, 0.12, "9000000.13"))
        assertEquals(MeterVerdict.OUTSIDE, verdict(9_000_000.01, 0.12, "9000000.13000001"))
        assertEquals(MeterVerdict.WITHIN, verdict(9_000_000.05, 0.01, "9000000,04"))
        assertEquals(MeterVerdict.WITHIN, verdict(1e12, 0.01, "999999999999.99"))
        assertEquals(MeterVerdict.OUTSIDE, verdict(1e12, 0.119999, "999999999999.88"))
        assertEquals(MeterVerdict.WITHIN, verdict(0.1, 0.000999999, "0.101"))
        assertEquals(MeterVerdict.OUTSIDE, verdict(0.1, 0.000999998, "0.101"))
    }

    @Test
    fun readoutShowsTheCorrectionForTheDigitsOnScreen() {
        val spec = specs.getValue("degF")
        fun issue(raw: String) = spec.meterCorrection(raw, spec.parse(raw))
        assertNull(issue(""))
        assertNull(issue("-"))
        assertNull(issue("-12.3456789012345"))
        assertNull(issue("54,1"))
        val extra = checkNotNull(issue("-12.34567890123456"))
        assertEquals("Delete extra digit", extra.hint)
        assertEquals(
            "Use at most 15 digits. Delete the extra digit before saving.",
            extra.explanation,
        )
        assertEquals(extra, issue("9000000000000000"))
        val rejected = checkNotNull(issue("99999"))
        assertEquals("Check value and unit", rejected.hint)
        assertEquals("Entry limits are -459.67 to 2500 °F.", rejected.explanation)
        assertEquals(rejected, issue("-459,68"))
        assertNull(issue("-459,67"))
        assertNull(issue("2500"))
        assertEquals("Use digits and at most one decimal point or comma.", issue("1.2.3")?.explanation)
        assertEquals(issue("1.2.3"), issue("1e4"))
        assertNull(issue("401")) // Unusual but allowed with confirmation.
    }

    @Test
    fun repairCheckUsesEntryLimitsForTheSelectedUnit() {
        fun warning(unit: String, raw: String): String? {
            val evidence = RepairEvidence(obj(), unit, specs.getValue(unit), 1.0)
            return RepairValidation(mapOf("after" to raw), obj(), evidence, false)
                .warnings.firstOrNull { it.field == "after" }?.message
        }
        assertEquals("Entry limits are -273.15 to 1370 °C.", warning("degC", "5444"))
        assertEquals("Entry limits are -14.7 to 3000 psig.", warning("psig", "-14,71"))
        assertEquals("Entry limits are 0 to 1000000000000 Ω.", warning("ohm", "-1"))
        assertEquals(ReadingStrings.digitLimit, warning("uF", "1234567890123456"))
        assertEquals(ReportStrings.confirmUnusual, warning("degF", "401"))
        assertNull(warning("degF", "54"))
    }

    @Test
    fun smallMeterDifferencesKeepTheirDirectionAndTheOriginalDecision() {
        val expected = obj("value" to 1, "unit" to "inWC", "tolerance" to 0)
        val above = meterScale(expected, "Pa", 249.088911)!!
        val below = meterScale(expected, "Pa", 249.088909)!!
        assertEquals("Less than 0.001 Pa above range", above.comparison("Pa"))
        assertEquals("Less than 0.001 Pa below range", below.comparison("Pa"))
        assertEquals("Within range", meterScale(expected, "Pa", 249.0889101)!!.comparison("Pa"))
        assertEquals(
            "0.001 in. WC above range",
            meterScale(expected, "inWC", 1.001)!!.comparison("in. WC"),
        )
    }

    @Test
    fun meterLabelsRoundDecimalTiesAndKeepNarrowTolerances() {
        assertEquals("0.501", formatReading(0.5005))
        assertEquals("-0.501", formatReading(-0.5005))
        assertEquals("0.00001", formatReading(0.00001))
        val fine = obj("value" to 1e12, "unit" to "ohm", "tolerance" to 0.00001)
        assertEquals("1000000000000 ± 0.00001 Ω", meterScale(fine, "ohm", null)!!.expected("Ω"))
        val temperature = obj("value" to 68, "unit" to "degF", "tolerance" to 0.00018)
        assertEquals("20 ± 0.0001 °C", meterScale(temperature, "degC", null)!!.expected("°C"))
    }

    @Test
    fun stepsInTheSelectedMeterUnitWithoutRounding() {
        assertEquals("160", step("165", -1, "Pa"))
        assertEquals("170", step("165", 1, "Pa"))
        assertEquals("170.20", step("165.20", 1, "Pa"))
        assertEquals("1.01", step("1", 1, "inWC"))
        assertEquals("10.01", step("10.00", 1, "inWC"))
        assertEquals("0.13345", step("0.12345", 1, "inWC"))
        assertEquals("0.00", step("-0.01", 1, "inWC"))
        assertEquals("-1.0", step("0.0", -1, "VDC"))
        assertEquals("1.000000000001", step("0.000000000001", 1, "VAC"))
        assertEquals("25.50", step("24,50", 1, "VAC"))
        assertEquals("1000000000000.00", step("999999999999.00", 1, "ohm"))
    }

    @Test
    fun stopsOnlyTheDirectionThatWouldCrossTheLimit() {
        for ((unit, spec) in specs) {
            val low = formatReading(spec.hard.start)
            val high = formatReading(spec.hard.endInclusive)
            assertNull(unit, step(low, -1, unit))
            assertNotNull(unit, step(low, 1, unit))
            assertNull(unit, step(high, 1, unit))
            assertNotNull(unit, step(high, -1, unit))
        }
        assertEquals("661", step("660", 1, "VAC"))
        assertEquals("15000", step("14999", 1, "VAC"))
        assertEquals("14999", step("15000", -1, "VAC"))
        assertNull(step("0.000001", -1, "VAC"))
        assertNull(step("249999", 1, "Pa"))
    }

    @Test
    fun doesNotRepairInvalidInputOrDiscardPrecisionToFit() {
        for (text in listOf("", "-", "1e2", "1.2.3", "15001", "0.123456789012345")) {
            assertNull(text, step(text, -1, "VAC"))
        }
        assertNull(step("9.12345678901234", 1, "VAC"))
        assertEquals("8.12345678901234", step("9.12345678901234", -1, "VAC"))
    }
}
