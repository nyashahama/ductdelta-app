package com.ductdelta.mobile

// Height is the space between system bars, in density-independent pixels.
// Keep a 64 dp key even if accessibility text requires the editor to scroll.
internal class MeterLayout(height: Float, fontScale: Float) {
    val inlineBack = height < 565f
    val compact = height < 725f || fontScale > 1.2f
    val titleLines = if (inlineBack && fontScale <= 1.2f) 1 else 2
    val sectionGap = if (inlineBack) 3 else 7
    val bottom = if (inlineBack) 3 else 24
    val rangeLine = 15
    val keyHeight = 64
    val keyGap = if (inlineBack) 2 else 5
}
