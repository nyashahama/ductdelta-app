package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class PlanRepairTests {
    private val old = Route(Page.REPAIR, "job", "unit", 2)
    private val new = Route(Page.REPAIR, "job", "unit", 3)
    private val plan = Route(Page.PLAN, "job", "unit", 2)
    private val job =
        obj(
            "id" to "job",
            "asset_id" to "unit",
            "asset" to obj("id" to "unit", "serial" to "123"),
            "assigned_to" to "tech",
            "status" to "in_progress",
            "version" to 2,
            "fix_record_ids" to JSONArray().put("first"),
            "session" to obj("id" to "visit", "job_id" to "job", "status" to "active"),
        )
    private val body =
        obj(
            "result" to "unable_to_verify",
            "summary" to "Test pending",
            "next_action" to "Return",
            "update_by" to "2099-01-01",
            "owner_id" to "lead",
        )
    private val repair =
        obj(
            "notes" to "Private note",
            "action" to "Fitted relay",
            "parts" to "1",
            "part0" to "Relay",
            "qty0" to "1",
            "result" to "unverified",
            "unverified" to "No access",
            "_fixCount" to "1",
            "_evidence" to "visit\nclear\n\n",
        )

    private suspend fun stage(api: ServiceStub, guided: Boolean = true): Workspace {
        val work = api.restore()
        val key = uuid7()
        val source =
            if (guided) job else job.adding(obj("status" to "open")).apply { remove("session") }
        val form = if (guided) repair else repair.adding(obj("_evidence" to "\nclear\n\n"))
        work.store(old.path, source)
        work.saveDraft(old.draft, form)
        work.saveDraft(plan.draft, body.adding(obj("_key" to key)))
        api.inspect = { method, retry, version ->
            assertEquals("POST", method)
            assertEquals(key, retry)
            assertEquals(2, version)
        }
        api.request = { path, request ->
            assertEquals(plan.path, path)
            assertEquals(body.length(), request?.length())
            planFields.forEach { assertEquals(body.str(it), request?.str(it)) }
            if (guided) throw IOException()
            source.adding(obj("version" to 3))
        }
        try {
            work.submitPlan(plan, body, key)
            assertFalse(guided)
            assertFalse(work.drafts.has(plan.draft))
        } catch (e: IOException) {
            if (e is ServiceError) throw e
            assertTrue(guided)
            assertEquals(key, work.drafts.obj(plan.draft).str("_key"))
        }
        api.inspect = { method, _, _ -> assertEquals("GET", method) }
        return work
    }

    @Test
    fun recordRepairAfterSavingPlanAndRestart() = runBlocking {
        val api = ServiceStub()
        val work = stage(api, false)
        val current = work.cached(old.path).adding(obj("version" to 3))
        api.request = { path, _ ->
            if (path == plan.path)
                obj("job" to current, "pending" to body.adding(obj("job_id" to "job")))
            else current
        }
        val restored = api.restore()
        restored.followUp("job", restored.get(old.path))
        val form = restored.drafts.obj(new.draft)
        assertEquals("Private note", form.str("notes"))
        assertEquals("unverified", form.str("result"))
        assertEquals("Relay", form.str("part0"))
        assertFalse(restored.drafts.has(old.draft))
        assertTrue(restored.queue.isEmpty())
    }

    @Test
    fun lostResponseResumesFromSavedDraftOnlyWithMatchingPlan() = runBlocking {
        val api = ServiceStub()
        stage(api)
        val current = job.adding(obj("version" to 3))
        val pending = body.adding(obj("job_id" to "job", "owner_id" to "other"))
        api.request = { _, _ -> obj("job" to current, "pending" to pending) }
        val work = api.restore()
        work.store(old.path, current)
        assertNull(work.resumePlanRepair(old, current))
        assertFalse(work.drafts.has(new.draft))
        pending.put("owner_id", "lead")
        assertEquals(0, api.restore("other").drafts.length())
        val restored = api.restore()
        assertEquals(new, restored.resumePlanRepair(old, current))
        val form = api.restore().drafts.obj(new.draft)
        assertEquals(repair.length(), form.length())
        repair.keys().forEach { assertEquals(repair.str(it), form.str(it)) }
        assertFalse(restored.drafts.has(old.draft))
    }

    @Test
    fun cannotMoveAcrossChangedWorkOrReplaceEdits() = runBlocking {
        val current = job.adding(obj("version" to 3))
        for (change in
            listOf(
                obj("assigned_to" to "other"),
                obj("tenant_id" to "another"),
                obj("asset" to obj("id" to "unit", "serial" to "456")),
                obj("session" to job.obj("session").adding(obj("id" to "other"))),
                obj("fix_record_ids" to JSONArray().put("another")),
                obj("fix_record_id" to "another"),
                obj("status" to "closed"),
                obj("version" to 4),
            )) {
            val api = ServiceStub()
            val work = stage(api)
            val latest = current.adding(change)
            api.request = { _, _ ->
                obj("job" to latest, "pending" to body.adding(obj("job_id" to "job")))
            }
            work.store(old.path, latest)
            work.followUp(old.id, latest)
            assertFalse(work.drafts.has(new.draft))
            assertEquals("Private note", work.drafts.obj(old.draft).str("notes"))
        }
        val api = ServiceStub()
        val restored = stage(api)
        api.request = { _, _ ->
            obj("job" to current, "pending" to body.adding(obj("job_id" to "job")))
        }
        restored.store(old.path, current)
        restored.saveDraft(new.draft, obj("notes" to "New report"))
        restored.followUp(old.id, current)
        assertEquals("New report", restored.drafts.obj(new.draft).str("notes"))
        assertEquals("Fitted relay", restored.drafts.obj(old.draft).str("action"))
        restored.saveDraft(new.draft, null)
        restored.saveDraft(old.draft, repair)
        restored.followUp(old.id, current)
        assertFalse(restored.drafts.has(new.draft))
        assertEquals("Private note", restored.drafts.obj(old.draft).str("notes"))
    }

    @Test
    fun pendingCloseAndConcurrentRepairEditRemainSeparate() = runBlocking {
        val api = ServiceStub()
        val work = stage(api)
        val current = job.adding(obj("version" to 3))
        work.store(old.path, current)
        work.enqueue(listOf(change("visit", "/sessions/visit/close", obj())))
        api.request = { _, _ ->
            obj("job" to current, "pending" to body.adding(obj("job_id" to "job")))
        }
        work.followUp(old.id, current)
        assertFalse(work.drafts.has(new.draft))
        work.discard("visit")
        api.request = { _, _ ->
            work.saveDraft(old.draft, work.drafts.obj(old.draft).adding(obj("notes" to "Changed")))
            obj("job" to current, "pending" to body.adding(obj("job_id" to "job")))
        }
        work.followUp(old.id, current)
        assertFalse(work.drafts.has(new.draft))
        assertEquals("Changed", work.drafts.obj(old.draft).str("notes"))
    }
}
