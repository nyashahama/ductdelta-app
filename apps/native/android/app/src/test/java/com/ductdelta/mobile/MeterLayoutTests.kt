package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class MeterLayoutTests {
    @Test
    fun standardTextKeepsTheScaleAndSaveAboveThreeButtonNavigation() {
        // A 568 dp screen with a 30 dp status bar and three buttons
        // has 490 dp left. The unit can be taller than the short prompt.
        for ((scale, line) in listOf(1f to 18, 1.15f to 22)) {
            for (height in 490..519) {
                val layout = MeterLayout(height.toFloat(), scale, 320f)
                assertTrue(layout.showMarks)
                val prompt = if (layout.toolsBesideKeys) layout.promptHeight else line
                val panel = 4 + prompt + 34 + 21 + 2 * layout.rangeLine + 4 * layout.readoutGap
                val tools = if (layout.toolsBesideKeys) 0 else 48 + layout.sectionGap
                val bottom = 4 + panel + tools + layout.keypadHeight + 2 * layout.sectionGap + 60
                assertTrue("Save ends at $bottom dp in $height dp at $scale", bottom + layout.bottom <= height)
            }
        }
    }

    @Test
    fun intermediateTextLeavesRoomToWrapTheTitleBeforeExpandingGaps() {
        // 115% type on Android 11. After the full readout returns, reserve
        // 25 dp for the unit, or 46 for a wrapping title, and both labels.
        for (height in 565..750) {
            val layout = MeterLayout(height.toFloat(), 1.15f, 360f)
            val prompt = if (layout.titleLines == 1) 25 else 46
            val scale = if (layout.compact) 12 + 50 + 21 else 24 + 48 + 80
            val panel = prompt + scale + 25 + 26 + 4 * layout.readoutGap
            val toolbar = if (layout.inlineBack) 0 else 56
            val bottom = toolbar + 4 + panel + 48 + layout.keypadHeight + 3 * layout.sectionGap + 60
            assertTrue("Save ends at $bottom dp in $height dp", bottom + 3 <= height)
        }
    }

    @Test
    fun largerRangeLabelsHaveRoomEvenBeforeTheNextFontPreset() {
        // The two labels switch away from the 15 dp lines just above 115%.
        for (scale in listOf(1.16f, 1.2f, 1.3f, 2f)) {
            val layout = MeterLayout(496f, scale, 320f)
            assertTrue("No room for a toolbar at $scale", layout.toolsBesideKeys)
            assertEquals(2, layout.titleLines)
        }
    }

    @Test
    fun enlargedMeterKeepsAllTargetsAboveBothAndroidNavigationModesOnSmallPhones() {
        // With a 30 dp status bar and three buttons, only 490 dp remain.
        // The enlarged two-line prompt, exact target and result took
        // 177.5 dp offline on Android 11, including a 21 dp scale and its gap.
        for (height in 490..568) {
            val layout = MeterLayout(height.toFloat(), 2f, 320f)
            // Reserve the same heading for both a long and a short unit.
            // The rest of the measured readout takes 103 dp plus the scale.
            val title = if (layout.toolsBesideKeys) layout.promptHeight else 53
            val display = title + 103 + if (layout.showMarks) 22 else 0
            assertTrue(title >= 48)
            val tools = if (layout.toolsBesideKeys) 0 else 48 + layout.sectionGap
            val grid = 4 * layout.keyHeight + 3 * layout.keyGap
            val saveBottom = 4 + display + tools + grid + 2 * layout.sectionGap + 64
            assertTrue("Save ends at $saveBottom dp in $height dp", saveBottom + layout.bottom <= height)
            assertEquals(64, layout.keyHeight)
            assertEquals(2, layout.titleLines)
            if (layout.toolsBesideKeys) {
                val keys = 320 - 2 * 14 - layout.toolWidth - layout.columnGap
                assertTrue(keys >= 3 * 64 + 2 * layout.keySpacing)
                assertEquals(grid, layout.keypadHeight)
                assertTrue(grid >= 5 * 48 && layout.toolWidth >= 48)
            }
        }
    }

    @Test
    fun shortPortraitOnlyMovesToolsWhenEnlargedLabelsNeedTheRoom() {
        assertTrue(MeterLayout(544f, 2f, 320f).toolsBesideKeys)
        assertTrue(MeterLayout(544f, 2f, 320f).showMarks)
        assertFalse(MeterLayout(496f, 1f, 320f).toolsBesideKeys)
        assertFalse(MeterLayout(568f, 2f, 360f).toolsBesideKeys)
        assertFalse(MeterLayout(296f, 2f, 520f).toolsBesideKeys)
        assertFalse(MeterLayout(496f, 2f, 300f).toolsBesideKeys)
    }

    @Test
    fun saveStaysVisibleAsEnlargedPhonesRestoreTheReadoutAndToolbar() {
        // 360 × 640 dp leaves 568 dp above three-button navigation. At 200%
        // text, allow 170 dp for the short display and 216 for the full one.
        for (height in 568..725) {
            val layout = MeterLayout(height.toFloat(), 2f, 360f)
            val toolbar = if (layout.inlineBack) 0 else 56
            val display = if (layout.shortDisplay) 170 else 216
            val keypad = 4 * layout.keyHeight + 3 * layout.keyGap
            val saveBottom = toolbar + 4 + display + 48 + keypad + 3 * layout.sectionGap + 64
            assertTrue("Save ends at $saveBottom dp in $height dp", saveBottom <= height)
            assertEquals(64, layout.keyHeight)
            assertEquals(2, layout.titleLines)
        }
        assertFalse(MeterLayout(616f, 2f).shortDisplay)
        assertFalse(MeterLayout(725f, 2f).inlineBack)
    }

    @Test
    fun enlargedControlsUseTheShortGapsBeforePushingSaveBelowTheScreen() {
        val short = MeterLayout(568f, 2f, 360f)
        val taller = MeterLayout(616f, 2f, 360f)
        assertEquals(short.sectionGap, taller.sectionGap)
        assertEquals(short.keyGap, taller.keyGap)
        assertEquals(2, taller.titleLines)
        assertTrue(taller.keyGap < MeterLayout(616f, 1f, 360f).keyGap)
    }

    @Test
    fun landscapeLeavesRoomForTwoUnitButtonsAndThreeFullKeysPerRow() {
        // 568 dp on a phone with and without a 48 dp navigation bar at the side.
        for (width in 520..568) {
            for (height in 269..320) {
                val layout = MeterLayout(height.toFloat(), 1f, width.toFloat())
                assertTrue(layout.sideBySide)
                val body = width - 2 * layout.sideMargin
                val display = maxOf(layout.minDisplay, (body + 1) / 2)
                assertTrue(display >= 6 * 48 + 4)
                val pad = body - display - layout.columnGap
                assertTrue(pad >= 3 * 64 + 2 * 6)
                val keys = 4 * layout.keyHeight + 3 * layout.keyGap
                assertTrue(4 + keys + layout.bottom <= height)
                // Check the taller of the two columns. At 320 dp, gesture
                // navigation leaves only 272 dp after both system bars.
                val panelHeight = 2 * 6 + 22 + 50 + 21 + 2 * layout.rangeLine + 4 * layout.readoutGap
                val saveBottom = 4 + panelHeight + 48 + 60 + 2 * layout.sectionGap
                assertTrue("Save ends at $saveBottom dp in $height dp", saveBottom + layout.bottom <= height)
            }
        }
    }

    @Test
    fun aNarrowWindowOrEnoughHeightKeepsTheStackedKeypad() {
        assertEquals(5, MeterLayout(296f, 1f, 520f).readoutGap)
        assertFalse(MeterLayout(296f, 1f, 519f).sideBySide)
        assertFalse(MeterLayout(496f, 1f, 720f).sideBySide)
        assertTrue(MeterLayout(296f, 2f, 520f).sideBySide)
    }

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
