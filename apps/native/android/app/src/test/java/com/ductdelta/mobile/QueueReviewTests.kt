package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class QueueReviewTests {
    @Test
    fun removalNamesTheAssignmentAndSeparatesTheServerWarning() = runBlocking {
        val work = ServiceStub().restore()
        val note =
            event("visit", "note", obj("text" to "Private")).put("awaiting_confirmation", true)
        val label = QueueLabel("Note", "Market · S/N 17", "08:35")
        work.enqueue(listOf(note))
        val single = requireNotNull(work.queueReview("visit"))
        assertEquals(label.summary, single.removalContext(label))
        assertTrue(single.consequences.contains("server may already have received"))
        work.enqueue(listOf(event("visit", "note", obj("text" to "More"))))
        val group = requireNotNull(work.queueReview("visit"))
        assertEquals(label.assignment, group.removalContext(label))
        assertTrue(group.consequences.contains("all 2 listed changes"))
        assertTrue(group.consequences.contains("server may already have received"))
        assertFalse(group.consequences.contains("Private"))
    }

    @Test
    fun discardCannotReachNewerOrAnotherAccountsChanges() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val first = event("visit", "note", obj("text" to "First"))
        val later = event("visit", "note", obj("text" to "More"))
        work.enqueue(listOf(first))
        val old = requireNotNull(work.queueReview("visit"))
        work.enqueue(listOf(later))
        assertThrows(ServiceError::class.java) { work.discard(old) }
        val current = requireNotNull(work.queueReview("visit"))
        val other = api.restore("other")
        other.enqueue(listOf(first, later))
        assertThrows(ServiceError::class.java) { other.discard(current) }
        api.restore()
        work.restore()
        assertThrows(ServiceError::class.java) { work.discard(current) }
        val fresh = requireNotNull(work.queueReview("visit"))
        val separate = event("other", "note", obj("text" to "Other"))
        work.enqueue(listOf(separate))
        work.discard(fresh)
        assertEquals(listOf(separate.id), work.queue.map { it.id })
    }

    @Test
    fun retryReleasesOnlyTheImmediatelyHeldChanges() = runBlocking {
        val work = ServiceStub().restore()
        fun item(status: Int) =
            event("visit", "note", obj("text" to "Check"))
                .adding(obj("error" to "Check", "status" to status))
        val first = item(422)
        val a = item(424)
        val next = item(422)
        val b = item(424)
        work.enqueue(listOf(first, a, next, b))
        val review = requireNotNull(work.queueReview("visit"))
        assertThrows(ServiceError::class.java) { work.retry(next.id, review) }
        work.retry(first.id, review)
        assertEquals(listOf(first.id, a.id), sendable(work.queue).map { it.id })
        assertEquals(listOf(0, 0, 422, 424), work.queue.map { it.int("status") })
        assertThrows(ServiceError::class.java) { work.discard(review) }
        assertThrows(ServiceError::class.java) { work.retry(first.id, review) }
        Unit
    }
}
