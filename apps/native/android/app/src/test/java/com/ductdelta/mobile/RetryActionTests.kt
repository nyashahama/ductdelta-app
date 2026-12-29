package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class RetryActionTests {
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
