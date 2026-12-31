package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class DraftExitTests {
    @Test
    fun onlyTheReviewedUnsavedFormCanBeLeft() {
        for (page in listOf(Page.NEW, Page.REPAIR, Page.EDIT, Page.READING, Page.VISIT)) {
            val route = Route(page, "a", "b", 3)
            val fields = mapOf("value" to "3.50")
            val prompt = DraftExit(route, fields, 8)
            assertTrue(prompt.matches(route, fields, 8))
            assertFalse(prompt.matches(route, fields, 9))
            assertFalse(prompt.matches(Route(page, "a", "b", 4), fields, 8))
            assertFalse(prompt.matches(route, mapOf("value" to "3.51"), 8))
            assertTrue(route.canReviewFailedDraft)
        }
        assertFalse(Route(Page.DAY).canReviewFailedDraft)
        assertFalse(Route(Page.START).canReviewFailedDraft)
    }
}
