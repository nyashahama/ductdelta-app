package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class DraftRemovalTests {
    @Test
    fun discardAppliesOnlyToTheExactEditionAndSignIn() {
        val work = ServiceStub().restore()
        val key = Route(Page.READING, uuid7(), uuid7(), 2).draft
        val next = Route(Page.READING, uuid7(), uuid7(), 4).draft
        val fields = obj("reading" to "23.", "unit" to "VAC")
        work.saveDraft(next, fields)
        work.saveDraft(key, fields)
        val edited = requireNotNull(work.draftRemoval(key))
        work.saveDraft(key, obj("reading" to "23.0", "unit" to "VAC"))
        assertThrows(ServiceError::class.java) { work.discardDraft(edited) }
        val old = requireNotNull(work.draftRemoval(key))
        work.restore()
        assertThrows(ServiceError::class.java) { work.discardDraft(old) }
        assertEquals("23.0", work.drafts.obj(key).str("reading"))
        val current = requireNotNull(work.draftRemoval(key))
        work.discardDraft(current)
        assertThrows(ServiceError::class.java) { work.discardDraft(current) }
        assertFalse(work.drafts.has(key))
        assertEquals("23.", work.drafts.obj(next).str("reading"))
        assertTrue(work.queue.isEmpty())
    }
}
