package com.ductdelta.mobile

// Use the remaining scroll viewport after the app bar, status, keyboard
// and form actions. Retain the chosen text size and scroll the text inside.
internal fun typingRows(
    lines: Int,
    viewport: Int,
    label: Int,
    line: Int,
    overhead: Int,
    correction: Int = 0,
): Int {
    if (lines == 1) return 1
    if (viewport <= 0) return 8
    return ((viewport - label - overhead - correction) / line.coerceAtLeast(1)).coerceIn(1, 8)
}
