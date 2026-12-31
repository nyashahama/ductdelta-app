package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class RetryActionTests {
    @Test
    fun waitUsesFullElapsedSecondsEvenAcrossAClockBoundary() {
        val delay = ActionDelay(seconds = 2, startedAtMs = 999)
        assertEquals(2, delay.remaining(998))
        assertEquals(2, delay.remaining(1_000))
        assertEquals(2, delay.remaining(1_998))
        assertEquals(1, delay.remaining(1_999))
        assertEquals(1, delay.remaining(2_998))
        assertEquals(0, delay.remaining(2_999))
        assertEquals(0, delay.remaining(50_999))
        assertEquals(Int.MAX_VALUE, ActionDelay(Int.MAX_VALUE, 0).remaining(999))
    }

    @Test
    fun countdownKeepsEachActionIdentifiableAndRespectsFormValidity() {
        val waiting = RetryAction("Read nameplate", 8)
        assertEquals("Read nameplate in 8 s", waiting.label)
        assertFalse(waiting.enabled)
        assertFalse(RetryAction("Find units", 1).enabled)
        assertFalse(RetryAction("Start diagnosis", 0, enabled = false).enabled)
        val ready = RetryAction("Start diagnosis", 0)
        assertEquals("Start diagnosis", ready.label)
        assertTrue(ready.enabled)
    }
}
