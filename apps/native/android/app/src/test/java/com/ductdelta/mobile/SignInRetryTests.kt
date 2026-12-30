package com.ductdelta.mobile

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import org.junit.Assert.*
import org.junit.Test

class SignInRetryTests {
    @Test
    fun oldEmailEditorCannotRedirectVerificationOrReplaceTheRestoredAddress() {
        val edits = InputEdits()
        val input = SignInInput(edits)
        val old = input.editor
        old.setTextAndPlaceCursorAtEnd(" Tech@example.test ")
        assertEquals("Tech@example.test", input.address)
        input.sent("tech@example.test")
        old.setTextAndPlaceCursorAtEnd("late@example.test")
        assertTrue(input.codeSent)
        assertEquals("tech@example.test", input.address)
        input.changeEmail()
        assertFalse(input.codeSent)
        assertEquals("tech@example.test", input.address)
        val restored = input.editor
        assertEquals(restored.text.length, restored.selection.start)
        input.clear()
        restored.setTextAndPlaceCursorAtEnd("other@example.test")
        assertEquals("", input.address)
    }

    @Test
    fun delayedCodeAndDoneCannotFollowChangeEmailOrResend() {
        val edits = InputEdits()
        val input = SignInInput(edits)
        val events = mutableListOf<String>()
        val emailDone = edits.onSubmit { events += "send" }
        input.sent("first@example.test")
        emailDone()
        val firstCode = edits.onChange { events += it }
        val firstDone = edits.onSubmit { events += "verify" }
        input.changeEmail()
        firstCode("123")
        input.sent("second@example.test")
        firstCode("123456")
        firstDone()
        val beforeResend = edits.onChange { events += it }
        input.sent("second@example.test")
        beforeResend("234567")
        assertTrue(events.isEmpty())
        val current = edits.onChange { events += it }
        current("9")
        current("987654")
        edits.onSubmit { events += "verify" }()
        assertEquals(listOf("9", "987654", "verify"), events)
    }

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
