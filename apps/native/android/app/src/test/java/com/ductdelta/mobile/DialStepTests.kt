package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class DialStepTests {
    private val units = json(java.io.File("../../shared/units.json").readText())
    private val specs = units.keys().asSequence().associateWith { UnitSpec(units.obj(it)) }

    private fun step(text: String, direction: Int, unit: String) =
        adjustReading(text, direction, unit, specs.getValue(unit))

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
