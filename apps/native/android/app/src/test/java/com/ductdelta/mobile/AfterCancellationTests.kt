package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class AfterCancellationTests {
    @Test
    fun onlyARejectedNonAccessCancellationLetsUnrelatedWorkProceed() {
        val row = change("j", "/jobs/j/cancel", obj(), version = 3)
        val later = change("j", "/jobs/j/close", obj())
        val second = change("j", "/jobs/j/cancel", obj(), version = 4)
        val rejected = row.adding(obj("status" to 412, "error" to "Changed"))
        assertEquals(listOf(later.id), sendable(listOf(rejected, later)).map { it.id })
        assertTrue(sendable(listOf(rejected, second)).isEmpty())
        assertTrue(sendable(listOf(rejected.adding(obj("status" to 403)), later)).isEmpty())
        assertTrue(
            sendable(listOf(rejected.adding(obj("path" to "/v1/jobs/x/cancel")), later)).isEmpty()
        )
        assertTrue(
            sendable(
                    listOf(
                        change("j", "/jobs", obj("id" to "j")).put("error", "Duplicate"),
                        rejected,
                        later,
                    )
                )
                .isEmpty()
        )
    }

    @Test
    fun singleDismissalRetainsNewerWorkAndDoesNotBypassAssignmentChecks() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val job =
            obj(
                "id" to "j",
                "asset_id" to "u",
                "asset" to obj("id" to "u"),
                "assigned_to" to "tech",
                "status" to "open",
                "version" to 3,
            )
        work.store("/jobs/j", job)
        val failed =
            change("j", "/jobs/j/cancel", obj(), version = 3)
                .put("status", 412)
                .put("error", "Changed")
        work.enqueue(listOf(failed))
        assertFalse(work.closeEvidence(Route(Page.REPAIR, "j", "u", 3), job).refused)
        assertThrows(ServiceError::class.java) {
            work.closeEvidence(Route(Page.REPAIR, "j", "u", 2), job)
        }
        val later = change("j", "/jobs/j/close", obj())
        work.enqueue(listOf(later))
        assertThrows(ServiceError::class.java) { work.dismissCancellation(later.id, "j") }
        assertThrows(ServiceError::class.java) { work.dismissCancellation(failed.id, "other") }
        work.dismissCancellation(failed.id, "j")
        assertEquals(listOf(later.id), api.restore().queue.map { it.id })
    }
}
