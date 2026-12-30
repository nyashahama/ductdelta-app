package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class VoiceInterruptionTests {
    @Test
    fun interruptionStopsAnActiveRecorderAndCancelStaysQuiet() {
        val gate = VoiceGate()
        for (held in listOf(false, true)) {
            val id = gate.begin(held)
            assertEquals(TakeResult.INTERRUPTED, gate.finish(id, TakeEnd.INTERRUPT, recording = true))
            assertFalse(gate.held)
            assertEquals(TakeResult.DISCARD, gate.finish(id, TakeEnd.RELEASE))
            for (recording in listOf(false, true)) {
                val retry = gate.begin(held)
                assertEquals(TakeResult.DISCARD, gate.finish(retry, TakeEnd.CANCEL, recording))
            }
        }
    }

    @Test
    fun interruptedRecorderCannotSubmitOrOfferReview() {
        val gate = VoiceGate()
        for (reason in listOf(TakeEnd.RELEASE, TakeEnd.SEND, TakeEnd.LIMIT)) {
            val id = gate.begin(reason == TakeEnd.RELEASE)
            assertEquals(TakeResult.INTERRUPTED, gate.finish(id, reason, recording = false))
            assertFalse(gate.canStart(id, true))
            assertFalse(gate.held)
            assertEquals(TakeResult.DISCARD, gate.finish(id, TakeEnd.SEND, recording = true))
        }
    }

    @Test
    fun lateInterruptionLeavesReplacementTakeAlone() {
        val gate = VoiceGate()
        val old = gate.begin(false)
        assertEquals(TakeResult.DISCARD, gate.finish(old, TakeEnd.CANCEL))
        val next = gate.begin(true)
        assertEquals(TakeResult.DISCARD, gate.finish(old, TakeEnd.INTERRUPT))
        assertEquals(TakeResult.DISCARD, gate.finish(old, TakeEnd.LIMIT, recording = false))
        assertTrue(gate.canStart(next, true))
        assertEquals(TakeResult.SUBMIT, gate.finish(next, TakeEnd.RELEASE, recording = true))
    }
}
