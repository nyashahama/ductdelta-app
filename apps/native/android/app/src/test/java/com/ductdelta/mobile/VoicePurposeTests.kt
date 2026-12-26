package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class VoicePurposeTests {
    @Test
    fun purposeExplainsTheEffectBeforeReleaseAndAfterTheLimit() {
        val choices =
            listOf(
                Triple(VoicePurpose.SYMPTOM, "transcribe", "Transcribe recording"),
                Triple(VoicePurpose.ANSWER, "send", "Send recording"),
                Triple(VoicePurpose.NOTE, "save", "Save voice note"),
            )
        for ((purpose, verb, commit) in choices) {
            assertEquals(commit, purpose.commit)
            assertEquals("Release to $verb", purpose.recording(held = true))
            assertEquals("Stop and $verb", purpose.recording(held = false))
            assertTrue(purpose.hint.contains("release to $verb"))
            assertTrue(purpose.hint.contains("slide away to cancel"))
            assertTrue(purpose.hint.contains("hands-free"))
            assertTrue(purpose.subject.isNotBlank())
        }
    }
}
