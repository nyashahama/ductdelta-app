package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class RecoveryDenialTests {
    @Test
    fun newerDenialKeepsTheChangeInSyncUntilAFreshRead() = runBlocking {
        val patch =
            obj(
                "root_cause" to "Fuse",
                "action" to "Replaced",
                "parts_used" to JSONArray(),
                "refrigerant" to JSONArray(),
                "fault_codes" to JSONArray(),
            )
        val report =
            obj(
                "id" to "fix",
                "job_id" to "job",
                "asset_id" to "unit",
                "version" to 2,
                "confirmed_by" to "tech",
                "editable_until" to "2099-01-01T00:00:00Z",
            )
        val visit = obj("id" to "visit", "job_id" to "job", "status" to "active")
        val job =
            obj(
                "id" to "job",
                "assigned_to" to "tech",
                "status" to "open",
                "version" to 3,
                "asset_id" to "unit",
                "asset" to obj("id" to "unit"),
                "session" to visit,
            )
        val repair =
            change(
                "visit",
                "/sessions/visit/close",
                obj(
                    "fix_record" to
                        patch.adding(obj("id" to "fix", "accepted_brain_conclusion" to false))
                ),
            )
        val edit = editChange(report, patch)
        for ((change, denied, source) in
            listOf(
                Triple(edit, "/fix-records/fix", report),
                Triple(repair, "/sessions/visit", visit),
            )) {
            val api = ServiceStub()
            val work = api.restore()
            val row = change.adding(obj("status" to 422, "error" to "Review"))
            work.enqueue(listOf(row))
            work.store(denied, source)
            var denying = false
            api.request = { path, _ ->
                if (denying) {
                    assertEquals(denied, path)
                    throw ServiceError(403, "Denied")
                }
                // A session can be denied after it was read, while the job is loading.
                if (path == "/sessions/visit") visit
                else {
                    denying = true
                    val refusal = runCatching { work.get(denied) }.exceptionOrNull()
                    assertEquals(403, (refusal as? ServiceError)?.status)
                    if (path == "/jobs/job") job else report
                }
            }
            val failure = runCatching { work.recoverChange(row, work.epoch) }.exceptionOrNull()
            assertEquals(409, (failure as? ServiceError)?.status)
            assertTrue(denying)
            assertEquals(0, work.cached(denied).length())
            assertEquals(listOf(row.id), work.queue.map { it.id })
            assertEquals(0, work.drafts.length())

            api.request = { path, _ -> if (path == "/jobs/job") job else source }
            val route = work.recoverChange(row, work.epoch)
            assertEquals("Replaced", work.drafts.obj(route.draft).str("action"))
            assertTrue(work.queue.isEmpty())
            assertEquals(0, work.cached(denied).length())
        }
    }
}
