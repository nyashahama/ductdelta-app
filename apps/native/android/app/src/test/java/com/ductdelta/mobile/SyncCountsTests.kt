package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class SyncCountsTests {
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
    fun waitingAndRefusedAreDisjointAndDraftsAreSeparate() {
        val rows =
            listOf(
                obj("id" to "one", "error" to "Denied"),
                obj("id" to "two"),
                obj("id" to "three", "speech_after" to 2),
            )
        val counts = SyncCounts(rows, 1)
        assertEquals(2, counts.waiting)
        assertEquals(1, counts.attention)
        assertEquals(1, counts.drafts)
        assertEquals("1 needs attention · 2 waiting", counts.status(false))
        assertEquals("Offline · 1 needs attention · 2 waiting", counts.status(true))
        assertEquals("Offline · Viewing saved work", SyncCounts(emptyList(), 0).status(true))
        assertEquals(0, SyncCounts(listOf(obj("error" to "Denied")), 0).waiting)
    }
}
