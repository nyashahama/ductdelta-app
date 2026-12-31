package com.ductdelta.mobile

// Dimensions exclude system bars and cutouts, in density-independent pixels.
// Keep a 64 dp key even if accessibility text requires the editor to scroll.
internal class MeterLayout(height: Float, fontScale: Float, width: Float = 0f) {
    // Below 496 dp the stacked keypad can hide the entered value. Reserve six
    // 48 dp controls, a gap between units, and three 64 dp keys with 6 dp gaps.
    val keyHeight = 64
    val keySpacing = 6
    val minDisplay = 6 * 48 + 4
    val columnGap = 8
    private val minColumns = minDisplay + columnGap + 3 * keyHeight + 2 * keySpacing
    val sideBySide = height < 496f && width >= minColumns + 2 * 8
    val sideMargin = if (sideBySide) minOf(20, (width.toInt() - minColumns) / 2) else 0

    // 274 dp of keys plus the top and bottom insets. Tighten gaps first.
    private val spread = sideBySide && height >= 281f

    // Restore the full readout before opening up the gaps. The separate
    // 56 dp toolbar is the last thing to return, once Save still fits.
    // With a wrapping title and enlarged labels, the full linear display
    // grows from 168 to 216 dp. Reserve that space at both transitions.
    // Switch both the range labels and the space reserved for them together.
    val enlarged = fontScale > 1.15f
    private val extra = if (enlarged) 48f else 0f
    val shortDisplay = height < 565f + extra
    val shortRange = shortDisplay && !enlarged
    val inlineBack = height < 660f + extra
    private val narrowGaps = height < 600f || (inlineBack && enlarged)
    val compact = height < 725f || enlarged
    // With three-button navigation a 568 dp phone can leave just 490 dp.
    // The regular readout, tools, digits and Save need 496 dp even after
    // tightening the gaps. Reuse the tool column below that height.
    private val stackedHeight = if (enlarged) 568 else 496
    val toolsBesideKeys = width >= 320 && width < height && height < stackedHeight
    val titleLines = if (narrowGaps && !enlarged && !toolsBesideKeys) 1 else 2
    private val lowClearance = !sideBySide && height < 500
    val promptHeight = 50
    val sectionGap = if (spread) 8 else if (lowClearance) 2 else if (narrowGaps) 3 else 7
    val bottom = if (inlineBack) 3 else 24
    val rangeLine = 15
    // The full landscape column needs 286 dp at normal type. The panel
    // takes 155, units 48, Save 60, the two gaps 16 and the outer insets 7.
    // Tighten its four internal gaps without shrinking the digits or buttons.
    val readoutGap =
        when {
            sideBySide && height < 286f -> 2
            !sideBySide && shortDisplay -> 1
            else -> 5
        }
    val keyGap = if (spread) keySpacing else if (narrowGaps) 2 else 5
    val keypadHeight = 4 * keyHeight + 3 * keyGap

    // At 320 dp wide we have 292 dp after page padding. Three 64 dp keys,
    // their gaps and the gutter need 212. Put the five 48 dp controls in
    // the remaining width to free a whole row above Save.
    val toolWidth = 76

    // A 178 dp readout, 262 dp grid, 64 dp action and 13 dp of spacing
    // need 517 dp. Keep the exact values and move the 21 dp scale to Help.
    val showMarks = !toolsBesideKeys || shortRange || height >= 520
}
