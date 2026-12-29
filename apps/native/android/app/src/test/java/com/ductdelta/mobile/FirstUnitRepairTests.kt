package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class FirstUnitRepairTests {
    private val job = uuid7()
    private val unit = uuid7()
    private val site = uuid7()
    private val order =
        obj(
            "id" to job,
            "status" to "open",
            "version" to 1,
            "assigned_to" to "tech",
            "reported_fault" to "Drip",
        )
    private val asset =
        obj(
            "id" to unit,
            "site_id" to site,
            "manufacturer_text" to "Test",
            "model_text" to "A1",
            "serial" to "S2",
        )
    private val link
        get() =
            change(job, "/jobs/$job", obj("asset_id" to unit), "PATCH", 1)
                .put("unit_preview", asset)

    private val target = Route(Page.REPAIR, job, unit, 2)

    @Test
    fun newJobClosesOnceBehindFirstUnitAfterRestart() {
        val api = ServiceStub()
        val original = api.restore()
        original.queueNewJob(mapOf("fault" to "Drip"), job)
        assertNull(original.firstUnitRepairRoute(jobView(obj("id" to job), original.queue)))
        original.enqueue(
            listOf(
                change(job, "/sites", obj("id" to site, "name" to "Depot")),
                change(job, "/assets", asset),
                link,
            )
        )
        val work = api.restore()
        val shown = jobView(obj("id" to job), work.queue)
        assertEquals(1, shown.int("version"))
        assertEquals(target, work.firstUnitRepairRoute(shown))
        assertNull(api.restore("other").firstUnitRepairRoute(shown))
        val reviewed = shown.adding(obj("version" to target.version, "assigned_to" to "tech"))
        assertEquals("Depot", reviewed.obj("asset").str("site_name"))
        assertEquals(0, work.closeEvidence(target, reviewed).visit.length())
        val fix =
            obj(
                "id" to uuid7(),
                "root_cause" to "Drain blocked",
                "action" to "Cleared drain",
                "accepted_brain_conclusion" to false,
            )
        work.enqueue(
            listOf(
                change(
                    job,
                    "/jobs/$job/close",
                    obj(
                        "fix_record" to fix,
                        "expected_asset_id" to target.context,
                        "expected_fix_count" to reviewed.strings("fix_record_ids").size,
                    ),
                )
            )
        )
        val reopened = api.restore()
        val rows = sendable(reopened.queue)
        assertEquals(
            listOf("/v1/jobs", "/v1/sites", "/v1/assets", "/v1/jobs/$job", "/v1/jobs/$job/close"),
            rows.map { it.str("path") },
        )
        assertEquals(job, rows.last().str("resource_id"))
        assertEquals(unit, rows.last().obj("body").str("expected_asset_id"))
        assertEquals(0, rows.last().obj("body").getInt("expected_fix_count"))
        assertNull(reopened.firstUnitRepairRoute(shown))
        assertThrows(ServiceError::class.java) { reopened.closeEvidence(target, reviewed) }
    }

    @Test
    fun matchingReceiptsPreserveDraftAndRecheckOwnership() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val create = change(job, "/jobs", obj("id" to job, "reported_fault" to "Drip"))
        val patch = link
        work.enqueue(listOf(create, patch))
        val shown =
            jobView(obj("id" to job), work.queue)
                .adding(obj("version" to 2, "assigned_to" to "tech"))
        work.saveDraft(target.draft, obj("action" to "Cleared drain"))
        api.request = { _, _ ->
            obj(
                "results" to
                    JSONArray().put(obj("id" to create.id, "status" to 201, "body" to order))
            )
        }
        work.sync()
        assertEquals(listOf(patch.id), work.queue.map { it.id })
        assertEquals(target, work.firstUnitRepairRoute(jobView(order, work.queue)))
        assertEquals(0, work.closeEvidence(target, shown).visit.length())
        work.store("/assets/$unit", asset)
        val linked = order.adding(obj("version" to 2, "asset_id" to unit))
        api.request = { _, _ ->
            obj(
                "results" to
                    JSONArray().put(obj("id" to patch.id, "status" to 200, "body" to linked))
            )
        }
        work.sync()
        val restored = api.restore()
        assertTrue(restored.queue.isEmpty())
        assertEquals("Cleared drain", restored.drafts.obj(target.draft).str("action"))
        assertEquals(0, restored.closeEvidence(target, shown).visit.length())
        assertThrows(ServiceError::class.java) {
            restored.closeEvidence(target, shown.adding(obj("assigned_to" to "other")))
        }
        restored.store(target.path, linked.adding(obj("assigned_to" to "other")))
        assertThrows(ServiceError::class.java) { restored.closeEvidence(target, shown) }
        Unit
    }

    @Test
    fun onlyMatchingFirstSelectionOnAssignedUnitlessJob() {
        val work = ServiceStub().restore()
        work.store(target.path, order)
        work.enqueue(listOf(link))
        val view = jobView(order, work.queue)
        val shown = view.adding(obj("version" to 2))
        assertEquals(target, work.firstUnitRepairRoute(view))
        assertEquals(0, work.closeEvidence(target, shown).visit.length())
        assertThrows(ServiceError::class.java) {
            work.closeEvidence(Route(Page.REPAIR, job, uuid7(), 2), shown)
        }
        assertThrows(ServiceError::class.java) {
            work.closeEvidence(Route(Page.REPAIR, job, unit, 1), shown)
        }
        for (change in
            listOf(
                obj("assigned_to" to "other"),
                obj("assigned_to" to JSONObject.NULL),
                obj("tenant_id" to "other"),
                obj("asset_id" to uuid7()),
                obj("fix_record_id" to "prior"),
                obj("fix_record_ids" to JSONArray().put("prior")),
                obj("fix_record_ids" to JSONArray().put(1)),
                obj("session" to obj("id" to "s", "job_id" to job, "status" to "active")),
                obj("version" to 2),
            )) {
            val changed = ServiceStub().restore()
            changed.store(target.path, order.adding(change))
            changed.enqueue(work.queue)
            assertNull(changed.firstUnitRepairRoute(view))
            assertThrows(ServiceError::class.java) { changed.closeEvidence(target, shown) }
        }
    }

    @Test
    fun refusedRecordsAndHiddenHistoryTakePrecedenceOverPreview() = runBlocking {
        val base = order.adding(obj("version" to 7))
        for (path in listOf(target.path, "/assets/$unit", "/sites/$site", "/fix-records/prior")) {
            val api = ServiceStub()
            val work = api.restore()
            val row = link.put("if_match", "\"7\"")
            work.store(target.path, base)
            work.enqueue(listOf(row))
            val view = jobView(base, work.queue)
            val route = Route(Page.REPAIR, job, unit, 8)
            assertEquals(route, work.firstUnitRepairRoute(view))
            if (path.startsWith("/fix-records/")) {
                work.store(
                    target.path,
                    base.adding(
                        obj(
                            "fix_record_id" to "prior",
                            "fix_record_ids" to JSONArray().put("prior"),
                        )
                    ),
                )
            }
            api.request = { _, _ -> throw ServiceError(403, "Denied") }
            runCatching { work.get(path) }
            assertNull(work.firstUnitRepairRoute(view))
            assertThrows(ServiceError::class.java) {
                work.closeEvidence(route, view.adding(obj("version" to 8)))
            }
        }
    }

    @Test
    fun conflictingFailedAndReplacedSetupCannotClose() {
        val patch = link
        val create = change(job, "/jobs", obj("id" to job))
        for (rows in
            listOf(
                listOf(
                    create.adding(obj("body" to obj("id" to job, "assigned_to" to "other"))),
                    patch,
                ),
                listOf(create, patch.adding(obj("error" to "Refused", "status" to 409))),
                listOf(create, change(job, "/assets", asset).put("error", "Duplicate"), patch),
                listOf(create, change(job, "/assets", asset.adding(obj("id" to uuid7()))), patch),
                listOf(create, patch.adding(obj("unit_preview" to obj("id" to uuid7())))),
                listOf(
                    create,
                    patch.adding(obj("body" to obj("asset_id" to unit, "assigned_to" to "other"))),
                ),
                listOf(create, patch.adding(obj("status" to 409))),
                listOf(create, patch.adding(obj("if_match" to "1"))),
                listOf(create, patch, link),
                listOf(create, patch, change(job, "/jobs/$job/cancel", obj())),
                listOf(create, patch, change("other", "/jobs/$job/close", obj())),
                listOf(create, patch, change("visit", "/sessions", obj("job_id" to job))),
            )) {
            val work = ServiceStub().restore()
            work.enqueue(rows)
            val view = jobView(obj("id" to job), rows)
            assertNull(work.firstUnitRepairRoute(view))
            assertThrows(ServiceError::class.java) {
                work.closeEvidence(
                    target,
                    view.adding(obj("version" to 2, "assigned_to" to "tech")),
                )
            }
        }
        val work = ServiceStub().restore()
        work.store(target.path, order)
        work.enqueue(listOf(patch))
        val shown = jobView(order, work.queue).adding(obj("version" to 2))
        work.discard(job)
        work.enqueue(listOf(link))
        assertThrows(ServiceError::class.java) { work.closeEvidence(target, shown) }
    }
}
