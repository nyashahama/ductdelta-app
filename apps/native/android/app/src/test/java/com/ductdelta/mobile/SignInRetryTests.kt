package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class SignInRetryTests {
    @Test
    fun onlyRejectedVerificationClearsAndRefocusesCode() {
        val rejection = ServiceError(401, "Invalid code")
        assertTrue(LoginFailure(rejection, true).rejected)
        assertFalse(LoginFailure(rejection, false).rejected)
        assertFalse(LoginFailure(ServiceError(503, "Unavailable"), true).rejected)
        assertFalse(LoginFailure(ServiceError(429, "Wait", 7), true).rejected)
    }

    @Test
    fun retryAfterReplacesTheFallbackAndStaysWithItsAddressAndAction() {
        val waits = LoginLimits()
        val email = "tech@example.test"
        val request = LoginFailure(ServiceError(429, "Wait", 5), false)
        val verify = LoginFailure(ServiceError(429, "Wait", 7), true)
        assertEquals(30, LoginFailure(ServiceError(429, "Wait"), false).seconds)
        assertEquals(1, LoginFailure(ServiceError(429, "Wait"), true).seconds)
        assertEquals(90, LoginFailure(ServiceError(429, "Wait", 90), false).seconds)
        assertFalse(request.message.contains("5 seconds"))
        assertTrue(LoginFailure.expired(request.message, 0, 2))
        assertFalse(LoginFailure.expired(verify.message, 0, 2))
        assertTrue(LoginFailure.expired(verify.message, 12, 0))
        assertFalse(LoginFailure.expired("No connection.", 0, 0))
        waits.pause(email, false, request.seconds, 100)
        waits.pause(email, true, verify.seconds, 100)
        assertEquals(5, waits.remaining(" Tech@EXAMPLE.test ", false, 100))
        assertEquals(0, waits.remaining("another@example.test", false, 100))
        assertEquals(0, waits.remaining(email, false, 105))
        assertEquals(2, waits.remaining(email, true, 105))
        assertEquals(0, waits.remaining(email, true, 107))
    }
}
