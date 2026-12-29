package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class TranscriptReviewTests {
    private fun review(
        typed: String?,
        words: String,
        reported: String = "Not cooling",
        key: String = "clip",
    ): TranscriptReview {
        val fields =
            mutableMapOf(
                "transcript" to words,
                "pendingAudio" to key,
                "_issueAudio" to "staged",
                "issuePhoto0" to "photo",
            )
        if (typed != null) fields["symptom"] = typed
        return TranscriptReview(reported, fields)
    }

    @Test
    fun replacementProtectsTypedWordsEvenWithoutAReportedIssue() {
        for (report in listOf("Not cooling", "")) {
            val draft = review("Fan turns slowly", "  Motor stops.  ", reported = report)
            assertTrue(draft.replacePrompt?.contains("Motor stops.") == true)
            assertNull(draft.approve(append = false))
            val accepted = draft.approve(append = false, confirmed = true)!!
            assertEquals("Motor stops.", accepted["symptom"])
            assertEquals("clip", accepted["issueAudio"])
            assertEquals("staged", accepted["_issueAudio"])
            assertEquals("photo", accepted["issuePhoto0"])
            assertNull(accepted["pendingAudio"])
            assertNull(accepted["transcript"])
            assertEquals(
                "Fan turns slowly\nMotor stops.",
                draft.approve(append = true)?.get("symptom"),
            )
        }
    }

    @Test
    fun unchangedAndEmptySymptomsNeedNoConfirmation() {
        for (typed in listOf(null, "Not cooling", "  ", "Motor stops.")) {
            val draft = review(typed, "Motor stops.")
            assertNull(draft.replacePrompt)
            assertEquals("Motor stops.", draft.approve(append = false)?.get("symptom"))
        }
        assertFalse(review("", "Motor stops.").offersAppend)
        assertFalse(review("Motor stops.", "Motor stops.").offersAppend)
        assertEquals(
            "Not cooling\nMotor stops.",
            review(null, "Motor stops.").approve(append = true)?.get("symptom"),
        )
    }

    @Test
    fun blankWordsAndMissingUploadsCannotBeApproved() {
        for (invalid in listOf(review("Typed", "  \n  "), review("Typed", "More", key = ""))) {
            assertFalse(invalid.canUse)
            assertFalse(invalid.canAppend)
            assertNull(invalid.approve(append = false, confirmed = true))
            assertNull(invalid.approve(append = true))
        }
    }

    @Test
    fun symptomLimitCountsTheLineBreakAndWholeUnicodeScalars() {
        val characters = "🧊".repeat(3998)
        val fits = review("A", characters)
        assertTrue(fits.canAppend)
        assertNull(fits.warning)
        val full = review("AB", characters)
        assertTrue(full.canUse)
        assertFalse(full.canAppend)
        assertNotNull(full.warning)
        assertNull(full.approve(append = true))
        val long = review("Typed", characters + "123")
        assertFalse(long.canUse)
        assertNotNull(long.warning)
        assertNull(long.approve(append = false, confirmed = true))
    }
}
