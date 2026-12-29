package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RepairConflictTests {
    val job =
        obj(
            "id" to "job",
            "status" to "in_progress",
            "asset_id" to "unit",
            "asset" to obj("id" to "unit"),
            "assigned_to" to "tech",
            "version" to 3,
            "fix_record_id" to "first",
            "fix_record_ids" to JSONArray().put("first"),
        )
    val sent =
        obj(
            "expected_asset_id" to "unit",
            "expected_fix_count" to 0,
            "fix_record" to obj("id" to "later", "root_cause" to "Pump", "action" to "Changed pump"),
        )
    val server =
        obj(
            "job_id" to "job",
            "asset_id" to "unit",
            "status" to "in_progress",
            "confirmed_at" to "2026-05-01T15:32:00Z",
            "root_cause" to "Fuse",
            "action" to "Changed fuse",
            "private" to "do not store",
        )

    fun receipt(row: Record, current: Record) =
        obj(
            "id" to row.id,
            "status" to 409,
            "problem" to obj("code" to "conflict", "status" to 409, "current" to current),
        )

    @Test
    fun keepOnlyVerifiedDetailsThroughRestartAndDiscardJustTheUnsentReport() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store("/jobs/job", job)
        val row = change("job", "/jobs/job/close", sent)
        work.enqueue(listOf(row))
        val ack = receipt(row, server)
        api.request = { _, _ -> obj("results" to JSONArray().put(ack)) }
        work.sync()
        val copy = api.restore()
        val saved = copy.queue.single()
        val comparison = requireNotNull(copy.repairComparison(saved))
        assertEquals("Changed fuse", comparison.action)
        assertTrue(comparison.reopened)
        assertFalse(saved.obj("confirmed_repair").has("private"))
        val own = requireNotNull(conflictReview(saved))
        assertTrue(own.text.contains("Changed pump"))
        assertFalse(own.text.contains("Changed fuse"))
        assertFalse(wireMutation(saved).has("confirmed_repair"))
        assertFalse(jobView(job, copy.queue).flag("pending"))
        assertTrue(
            jobView(
                    job.adding(
                        obj("fix_record_ids" to JSONArray(), "fix_record_id" to JSONObject.NULL)
                    ),
                    copy.queue,
                )
                .flag("pending")
        )
        copy.store("/jobs/job", job.adding(obj("assigned_to" to "other", "version" to 4)))
        assertNull(copy.repairComparison(saved))
        copy.store("/jobs/job", job.adding(obj("version" to 5)))
        val later =
            change(
                "job",
                "/jobs/job/close",
                sent.adding(obj("expected_fix_count" to 1, "fix_record" to obj("id" to "new"))),
            )
        copy.enqueue(listOf(later))
        assertEquals(listOf(later.id), sendable(copy.queue).map { it.id })
        copy.discardReport(saved.id, copy.epoch)
        assertEquals(later.id, api.restore().queue.single().id)
        assertTrue(runCatching { copy.discardReport(later.id, copy.epoch) }.isFailure)
    }

    @Test
    fun importedRefusalRetainsItsCheckedComparison() {
        val id = uuid7()
        val details = server.adding(obj("job_id" to id))
        val item =
            obj(
                "id" to uuid7(),
                "resource_id" to id,
                "method" to "POST",
                "path" to "/v1/jobs/$id/close",
                "body_json" to sent.toString(),
                "server_current" to details.toString(),
                "status" to "needs_attention",
                "last_status_code" to "409",
            )
        val stored = EarlierWork(listOf(item), emptyList()).changes.single()
        assertEquals("Changed fuse", repairConflict(stored)?.action)
        assertFalse(stored.has("server_current"))
        assertFalse(stored.obj("confirmed_repair").has("private"))
    }

    @Test
    fun noMatchForWrongUnitJobSessionTimeOrUnknownStatus() {
        val row = change("job", "/jobs/job/close", sent)
        val closed = server.adding(obj("status" to "closed"))
        assertFalse(
            requireNotNull(
                    repairConflict(reconcile(listOf(row), listOf(receipt(row, closed))).single())
                )
                .reopened
        )
        val broken =
            listOf(
                obj("job_id" to "elsewhere"),
                obj("asset_id" to "other"),
                obj("status" to "open"),
                obj("root_cause" to ""),
                obj("action" to "bad\u0000text"),
                obj("confirmed_at" to "not a date"),
            )
        for (extra in broken) {
            val refused =
                reconcile(listOf(row), listOf(receipt(row, server.adding(extra)))).single()
            assertNull(repairConflict(refused))
            assertFalse(refused.has("confirmed_repair"))
        }
        val guided = change("job", "/sessions/job/close", sent)
        assertNull(
            repairConflict(reconcile(listOf(guided), listOf(receipt(guided, server))).single())
        )
    }
}
