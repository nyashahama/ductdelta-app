package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class DialStepTests {
    private val units = json(java.io.File("../../shared/units.json").readText())
    private val specs = units.keys().asSequence().associateWith { UnitSpec(units.obj(it)) }

    private fun step(text: String, direction: Int, unit: String) =
        adjustReading(text, direction, unit, specs.getValue(unit))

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
