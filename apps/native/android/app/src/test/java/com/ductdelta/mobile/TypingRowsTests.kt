package com.ductdelta.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

class TypingRowsTests {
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
