package com.ductdelta.mobile

// Height is the space between system bars, in density-independent pixels.
// Keep a 64 dp key even if accessibility text requires the editor to scroll.
internal class MeterLayout(height: Float, fontScale: Float) {
    // Restore the full readout before opening up the gaps. The separate
    // 56 dp toolbar is the last thing to return, once Save still fits.
    val shortDisplay = height < 565f
    private val narrowGaps = height < 600f
    val inlineBack = height < 660f
    val compact = height < 725f || fontScale > 1.2f
    val titleLines = if (narrowGaps && fontScale <= 1.2f) 1 else 2
    val sectionGap = if (narrowGaps) 3 else 7
    val bottom = if (inlineBack) 3 else 24
    val rangeLine = 15
    val keyHeight = 64
    val keyGap = if (narrowGaps) 2 else 5
}
