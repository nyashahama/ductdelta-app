package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class CodeLayoutTests {
    @Test fun retryMessageRespectsSingularAndKeepsUnthrottledDetails() {
        assertEquals("Try again in 1 second.",ServiceError(429,"reason",retryAfter=1).message)
        assertEquals("Try again in 2 seconds.",ServiceError(429,"reason",retryAfter=2).message)
        assertEquals("reason",ServiceError(429,"reason").message)
    }

    @Test fun allowWelcomeWithSpaceAboveTheKeyboard() {
        assertTrue(CodeLayout(typing = false,compact = true,digits = 0,wait = 0).showWelcome)
        assertTrue(CodeLayout(typing = true,compact = false,digits = 0,wait = 0).showWelcome)
        assertFalse(CodeLayout(typing = true,compact = true,digits = 0,wait = 0).showWelcome)
    }

    @Test fun showUsefulActionsWithTheKeypadOpen() {
        val rejected = LoginFailure(ServiceError(401,"Invalid"),true).message
        val short = CodeLayout(typing = true,compact = true,digits = 0,wait = 0)
        assertEquals("Try the latest code.",short.feedback(rejected))
        assertEquals("Invalid email.",short.feedback("Enter a valid work email."))
        assertEquals("No connection.",short.feedback("No connection. Check your network and try again."))
        assertEquals("Keep this device.",short.feedback("Keep this device."))
        assertFalse(short.showVerify)
        assertEquals("Use within 10 min",short.expiry)
        val full = CodeLayout(typing = false,compact = true,digits = 1,wait = 0)
        assertTrue(full.showVerify)
        assertEquals(rejected,full.feedback(rejected))
        assertEquals("Enter the six digits within 10 minutes.",full.expiry)
        assertTrue(CodeLayout(typing = true,compact = false,digits = 6,wait = 0).showVerify)
        assertTrue(CodeLayout(typing = true,compact = true,digits = 4,wait = 30).showVerify)
    }
}
