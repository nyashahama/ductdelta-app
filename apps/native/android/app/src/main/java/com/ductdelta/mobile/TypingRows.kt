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

// Reserve a row and its label, including 40 dp for field padding and the
// label gap. On short forms the app bar and Sync scroll with the inputs.
// The form action stays at the bottom of the usable window.
internal fun scrollFormHeader(
    typing: Boolean,
    available: Float,
    line: Float,
    sync: Boolean,
    longTitle: Boolean = false,
): Boolean {
    val title = if (longTitle) maxOf(48f, 2 * line + 6f) else 48f
    val banner = if (sync) maxOf(48f, 2 * line + 6f) else 0f
    return typing && available < title + banner + 74f + 40f + 2 * line
}
