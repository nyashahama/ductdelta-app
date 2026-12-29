package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class LoginTests {
    @Test
    fun separateVerificationAndRequestWaitsSurviveEditingEmail() {
        val waits = LoginLimits()
        waits.pause("Tech@Example.test", false, 30, 100)
        waits.pause("tech@example.test", true, 60, 110)
        waits.pause("second@example.test", false, 40, 120)
        assertEquals(6, waits.remaining("tech@example.test", false, 124))
        assertEquals(46, waits.remaining("tech@example.test", true, 124))
        assertEquals(0, waits.remaining("second@example.test", true, 124))
        assertEquals(0, waits.remaining("Tech@example.test", false, 170))
        assertEquals(0, waits.remaining("tech@example.test", true, 170))
        assertEquals("123456", loginCode("12 34-56"))
        assertEquals("12345", loginCode("A12345"))
        assertEquals("", loginCode("１２３４５６"))
    }
}
