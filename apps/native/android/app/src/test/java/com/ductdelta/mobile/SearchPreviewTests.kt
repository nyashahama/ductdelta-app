package com.ductdelta.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SearchPreviewTests {
    private val start = "Fan cycles after a restart. ".repeat(8)

    @Test
    fun distinguishTwoMatchesAfterTheFirst140Characters() {
        val east = start + "East probe reads FL-003.20."
        val west = start + "West probe reads FL-003.21."
        assertEquals("East probe reads FL-003.20.", searchPreview(east, "fl-003."))
        assertEquals("West probe reads FL-003.21.", searchPreview(west, "fl-003."))
        assertEquals("Fan sticks.", searchPreview("Fan sticks.", "fan"))
    }

    @Test
    fun retainTheFullLiteralQueryAndMarkTrailingOmissions() {
        val code = "0" + "d-".repeat(100)
        val result = searchPreview(start + code + " " + start, code)
        assertTrue(result.startsWith(code))
        assertTrue(result.endsWith("…"))
        assertTrue(searchPreview(start + "A\n\t045%_+", "a\n\t045%_+").contains("A 045%_+"))
    }

    @Test
    fun historyAndOtherMatchesKeepTheBeginningOfTheFault() {
        val limit = "a".repeat(139) + "🧊"
        assertEquals(limit, searchPreview(limit))
        assertEquals("a".repeat(139) + "…", searchPreview(limit + " later"))
        assertEquals(searchPreview(start), searchPreview(start, "WO-17"))
        assertTrue(searchPreview(start).startsWith("Fan cycles"))
    }
}
