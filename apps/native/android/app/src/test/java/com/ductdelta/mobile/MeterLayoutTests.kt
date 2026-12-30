package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class MeterLayoutTests {
    @Test
    fun largeTextCanWrapThePromptWithoutShrinkingTheKeys() {
        assertEquals(1, MeterLayout(496f, 1f).titleLines)
        assertTrue(MeterLayout(496f, 1.3f).titleLines > 1)
        assertTrue(MeterLayout(725f, 1f).titleLines > 1)
        assertEquals(64, MeterLayout(496f, 2f).keyHeight)
    }

    @Test
    fun saveStaysAboveTheSystemBarsOnMediumPhones() {
        // 360 × 640 dp can leave 568 dp with three-button navigation
        // or 616 dp with no software navigation bar.
        for (height in 565 until 725) {
            val layout = MeterLayout(height.toFloat(), 1f)
            assertFalse(layout.shortDisplay)
            val toolbar = if (layout.inlineBack) 0 else 56
            val keypad = 4 * layout.keyHeight + 3 * layout.keyGap
            // At normal type the full-size linear display takes 168 dp for a
            // single line. Reserve a second title line if the layout permits it.
            val display = 168 + (layout.titleLines - 1) * 20
            val bottom = toolbar + 4 + display + 48 + keypad + 3 * layout.sectionGap + 60
            assertTrue("Save ends at $bottom dp in $height dp", bottom <= height)
            assertTrue(layout.keyHeight >= 64)
        }
    }

    @Test
    fun allKeysAndSubmitFitOnTheShortestSupportedScreen() {
        val layout = MeterLayout(height = 496f, fontScale = 1f)
        assertTrue(layout.inlineBack)
        assertTrue(layout.compact)
        val header = 17 + 1 + 34
        val display = header + 1 + 21 + 1 + layout.rangeLine * 2 + 1 + 4
        val keypad = 4 * layout.keyHeight + 3 * layout.keyGap
        val total = 4 + display + 48 + keypad + 60 + 3 * layout.sectionGap + layout.bottom
        assertTrue("Needs $total dp", total <= 496)
        assertTrue(layout.keyHeight >= 64)
        assertFalse(MeterLayout(660f, 1f).inlineBack)
        assertTrue(MeterLayout(660f, 1f).compact)
        assertFalse(MeterLayout(800f, 1f).compact)
        assertTrue(MeterLayout(800f, 1.4f).compact)
    }
}
