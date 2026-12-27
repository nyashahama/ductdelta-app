package com.ductdelta.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

class TypingRowsTests {
    @Test
    fun aReportKeepsTheActiveLineWhenTheKeyboardAndSyncUseMostOfTheHeight() {
        // Heights exclude system bars and the software keyboard.
        assertEquals(false, scrollFormHeader(false, 161f, 38f, true))
        assertEquals(false, scrollFormHeader(true, 473f, 38f, true))
        assertEquals(false, scrollFormHeader(true, 249f, 38f, false))
        assertEquals(true, scrollFormHeader(true, 249f, 38f, false, longTitle = true))
        assertEquals(true, scrollFormHeader(true, 249f, 38f, true))
        assertEquals(true, scrollFormHeader(true, 212f, 38f, false))
        assertEquals(false, scrollFormHeader(true, 212f, 23f, false))
        assertEquals(true, scrollFormHeader(true, 161f, 38f, true))
    }

    @Test
    fun onlyLimitMultilineEditorsWhenTheKeyboardNeedsTheSpace() {
        assertEquals(1, typingRows(1, 400, 21, 23, 40))
        assertEquals(8, typingRows(3, 0, 22, 23, 40))
        assertEquals(8, typingRows(3, 300, 22, 23, 40))
        assertEquals(2, typingRows(3, 140, 30, 33, 40))
        assertEquals(1, typingRows(3, 132, 30, 33, 40))
        assertEquals(1, typingRows(3, 68, 40, 42, 40))
    }
}
