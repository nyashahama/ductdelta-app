package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class RepairAxisTests {
    private fun scale(target: Double, tolerance: Double?) =
        MeterScale(target, tolerance, null, false)

    @Test
    fun zeroAndTheWholeExpectedRangeShareTheAxis() {
        for ((target, delta) in listOf(-4.0 to 1.0, 1.0 to 5.0, 0.0 to 2.0)) {
            val axis = RepairAxis(8.0, 2.0, scale(target, delta))
            assertTrue(axis.origin > 0f)
            assertTrue(axis.position(target - delta) < axis.origin)
            assertTrue(axis.position(target - delta) >= 0f)
            assertTrue(axis.position(target + delta) <= 1f)
            assertEquals(axis.position(0.0), axis.origin, 0f)
        }
    }

    @Test
    fun bothReadingsUseTheSameReferenceWithoutImplyingAPass() {
        val axis = RepairAxis(72.0, 54.0, scale(55.0, 3.0))
        val expected = checkNotNull(axis.reference)
        assertEquals(0f, axis.origin, 0f)
        assertTrue(axis.position(72.0) > expected.endInclusive)
        assertTrue(axis.position(54.0) in expected)
        assertEquals(0.75f, axis.position(54.0) / axis.position(72.0), 1e-6f)
        val single = checkNotNull(RepairAxis(-3.0, 1.0, scale(-2.0, null)).reference)
        assertEquals(single.start, single.endInclusive, 0f)
        assertNull(RepairAxis(7.0, null, null).reference)
        val zero = RepairAxis(0.0, 0.0, scale(0.0, 0.0))
        assertEquals(0f, zero.position(0.0), 0f)
        assertEquals(0f..0f, zero.reference)
    }
}
