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
    val shortDisplay = height < 565f
    val inlineBack = height < 660f
    private val narrowGaps = height < 600f || (inlineBack && fontScale > 1.2f)
    val compact = height < 725f || fontScale > 1.2f
    val titleLines = if (narrowGaps && fontScale <= 1.2f) 1 else 2
    val sectionGap = if (spread) 8 else if (narrowGaps) 3 else 7
    val bottom = if (inlineBack) 3 else 24
    val rangeLine = 15
    val keyGap = if (spread) keySpacing else if (narrowGaps) 2 else 5
}
