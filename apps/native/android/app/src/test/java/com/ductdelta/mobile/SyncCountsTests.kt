package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class SyncCountsTests {
    @Test
    fun anEmptyQueueIsNotAReceiptForAnUnfinishedDraft() {
        assertEquals("No changes waiting", SyncCounts(emptyList(), 1).status(false))
        assertEquals("No changes waiting", SyncCounts(emptyList(), 0).status(false))
        val draft = SyncCounts(emptyList(), 1, hasSent = true)
        assertFalse(draft.allSent)
        assertEquals("1 draft · Only on this phone", draft.draftDetail)
        assertEquals("No changes waiting", draft.heading(offline = true, waitingOnSpeech = false))
        assertEquals("No changes waiting", draft.status(false))
    }

    @Test
    fun onlyConfirmAnOnlineSendAfterCheckingEarlierWork() {
        val sent = SyncCounts(emptyList(), 0, hasSent = true)
        assertTrue(sent.allSent)
        assertEquals("All changes sent", sent.heading(offline = false, waitingOnSpeech = false))
        assertEquals("No changes waiting", sent.heading(offline = true, waitingOnSpeech = false))
        val unknown = SyncCounts(emptyList(), 0, hasSent = true, earlierClear = false)
        assertNull(unknown.heading(offline = false, waitingOnSpeech = false))
        assertEquals("Check earlier work", unknown.status(false))
        val pending = SyncCounts(listOf(obj("speech_after" to 2)), 2, hasSent = true)
        assertEquals("Saved recordings", pending.heading(offline = false, waitingOnSpeech = true))
        assertEquals("1 waiting", pending.heading(offline = false, waitingOnSpeech = false))
        assertEquals("2 drafts · Only on this phone", pending.draftDetail)
    }

    @Test
    fun signOutExplainsWhatWillBeLostAndWhichReviewWillHelp() {
        assertNull(SyncCounts(emptyList(), 0).signOutWarning)
        assertEquals(
            "Signing out removes your drafts from this phone. Finish them first. Drafts don’t sync automatically.",
            SyncCounts(emptyList(), 1).signOutWarning,
        )
        assertEquals(
            "Signing out removes unsent changes from this phone. Check sync first.",
            SyncCounts(listOf(obj("error" to "Denied")), 0).signOutWarning,
        )
        assertEquals(
            "Signing out removes unsent changes and drafts from this phone. Sync changes and finish your drafts first.",
            SyncCounts(listOf(obj("id" to "one")), 1).signOutWarning,
        )
    }

    @Test
    fun meterKeepsEachCountOnItsOwnLineAndNamesTheFullStatus() {
        val queue = listOf(obj("error" to "Denied"), obj("id" to "two"))
        val mixed = SyncCounts(queue, 4)
        val label = mixed.meterStatus(true)
        assertEquals("Offline\n1 to review\n1 waiting", label.compact)
        assertEquals("Offline · 1 needs attention · 1 waiting", label.full)
        assertEquals("1 to review\n1 waiting", mixed.meterStatus(false).compact)
        assertEquals("Offline\n1 waiting", SyncCounts(queue.drop(1), 0).meterStatus(true).compact)
        assertEquals("Offline\nViewing saved work", SyncCounts(emptyList(), 1).meterStatus(true).compact)
    }

    @Test
    fun waitingAndRefusedAreDisjointAndDraftsAreSeparate() {
        val rows =
            listOf(
                obj("id" to "one", "error" to "Denied"),
                obj("id" to "two"),
                obj("id" to "three", "speech_after" to 2),
            )
        val counts = SyncCounts(rows, 1)
        assertEquals("1 needs attention", counts.heading(offline = true, waitingOnSpeech = false))
        assertEquals(2, counts.waiting)
        assertEquals(1, counts.attention)
        assertEquals(1, counts.drafts)
        assertEquals("1 needs attention · 2 waiting", counts.status(false))
        assertEquals("Offline · 1 needs attention · 2 waiting", counts.status(true))
        assertEquals("Offline · Viewing saved work", SyncCounts(emptyList(), 0).status(true))
        assertEquals(0, SyncCounts(listOf(obj("error" to "Denied")), 0).waiting)
    }
}
