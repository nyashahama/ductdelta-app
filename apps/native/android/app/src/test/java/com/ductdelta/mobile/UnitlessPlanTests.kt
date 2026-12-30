package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class UnitlessPlanTests {
    private val id = uuid7()
    private val key = uuid7()
    private val route = Route(Page.PLAN, id, "", 2)
    private val job =
        obj(
            "id" to id,
            "asset_id" to JSONObject.NULL,
            "status" to "open",
            "assigned_to" to "tech",
            "version" to 2,
        )
    private val body =
        obj(
            "result" to "needs_lead",
            "owner_id" to "tech",
            "summary" to "Access needed",
            "next_action" to "Arrange entry",
            "update_by" to "2099-01-01",
        )

    @Test
    fun workOrderAndLinkBeforeIdentification() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val pending =
            body.adding(
                obj("job_id" to id, "owner_active" to true, "overdue" to false, "owner_name" to "Alex")
            )
        var current = job
        api.request = { path, _ ->
            if (path == route.path) obj("job" to current, "pending" to pending) else current
        }
        assertEquals(route, work.resolveLink("ductdelta://job/$id/follow-up"))
        val state = work.followUp(id, work.get("/jobs/$id"))
        assertFalse(state.flag("blocked"))
        assertNotNull(customerUpdate(state, id, "", "2030-01-01"))
        work.enqueue(listOf(change(id, "/jobs/$id", obj("asset_id" to uuid7()), "PATCH", 2)))
        assertTrue(work.followUp(id).flag("blocked"))
        work.discard(id)
        for (update in
            listOf(
                obj("assigned_to" to "other"),
                obj("status" to "closed"),
                obj("tenant_id" to "other"),
                obj("refused" to true),
                obj("version" to 1),
                obj("asset_id" to true),
                obj("asset" to obj("id" to uuid7())),
            )) {
            current = job.adding(update)
            val denied = work.followUp(id, job)
            assertTrue(update.toString(), denied.flag("blocked"))
            assertNull(customerUpdate(denied, id, "", "2030-01-01"))
        }
    }

    @Test
    fun offlineDraftStaysWithOriginalRevisionAfterIdentification() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store("/jobs/$id", job)
        work.saveDraft(route.draft, body.adding(obj("_key" to key)))
        val restored = api.restore()
        val saved = restored.cached("/jobs/$id")
        val offline = restored.followUp(id, saved)
        assertTrue(offline.flag("offline"))
        assertEquals(route, restored.planRoute(offline.obj("job"), id))
        for (change in listOf(obj("asset_id" to uuid7()), obj("version" to 3))) {
            val current = job.adding(change)
            api.request = { _, request ->
                assertNull(request)
                obj("job" to current)
            }
            val state = restored.followUp(id, saved)
            assertNotEquals(route, restored.planRoute(state.obj("job"), id))
            assertEquals(key, restored.drafts.obj(route.draft).str("_key"))
            assertTrue(restored.queue.isEmpty())
        }
    }

    @Test
    fun onlyNewerMatchingReceiptClearsTheRetry() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        api.inspect = { method, retry, version ->
            assertEquals("POST", method)
            assertEquals(key, retry)
            assertEquals(2, version)
        }
        val receipt = job.adding(obj("version" to 3))
        assertFalse(planReceipt(receipt, id, uuid7(), 2))
        for (response in
            listOf(
                job,
                receipt.adding(obj("asset_id" to uuid7())),
                receipt.adding(obj("id" to uuid7())),
                json(receipt.toString()).apply { remove("asset_id") },
                receipt.adding(obj("asset_id" to "")),
                receipt.adding(obj("version" to 4)),
                receipt.adding(obj("assigned_to" to "other")),
                receipt.adding(obj("refused" to true)),
                receipt.adding(obj("tenant_id" to "other")),
                receipt.adding(obj("status" to "closed")),
                receipt.adding(obj("version" to 3.5)),
            )) {
            work.saveDraft(route.draft, body.adding(obj("_key" to key)))
            api.request = { _, _ -> response }
            try {
                work.submitPlan(route, body, key)
                fail("Cleared an unverified draft for $response")
            } catch (error: ServiceError) {
                assertEquals(PlanStrings.unconfirmed, error.message)
            }
            assertEquals(key, work.drafts.obj(route.draft).str("_key"))
        }
        assertEquals(0, api.restore("other").drafts.length())
        val restored = api.restore()
        api.request = { _, _ -> receipt }
        restored.submitPlan(route, body, key)
        assertFalse(api.restore().drafts.has(route.draft))
    }

    @Test
    fun submitRechecksTheSavedJob() = runBlocking {
        for (change in
            listOf(
                obj("version" to 3),
                obj("assigned_to" to "other"),
                obj("asset_id" to uuid7()),
                obj("refused" to true),
                obj("tenant_id" to "other"),
                obj("status" to "closed"),
            )) {
            val api = ServiceStub()
            val work = api.restore()
            api.request = { _, _ -> error("Sent against changed work") }
            work.store("/jobs/$id", job.adding(change))
            work.saveDraft(route.draft, body.adding(obj("_key" to key)))
            try {
                work.submitPlan(route, body, key)
                fail("Cleared the follow-up")
            } catch (error: ServiceError) {
                assertEquals(PlanStrings.checkJob, error.message)
            }
            assertEquals(key, api.restore().drafts.obj(route.draft).str("_key"))
        }
    }

    @Test
    fun submitRechecksEveryEditedField() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val path = "/jobs/$id"
        val edited =
            body.adding(obj("_key" to key, "summary" to " Access needed ", "update_by" to "20990101"))
        val receipt = job.adding(obj("version" to 3))
        var sent = 0
        api.request = { _, _ ->
            sent++
            receipt
        }
        work.store(path, job)
        for (field in planFields) {
            work.saveDraft(route.draft, edited.adding(obj(field to "changed")))
            try {
                work.submitPlan(route, body, key)
                fail("Sent an earlier value for $field")
            } catch (error: ServiceError) {
                assertEquals(PlanStrings.review, error.message)
            }
            assertEquals("changed", work.drafts.obj(route.draft).str(field))
        }
        assertEquals(0, sent)
        work.saveDraft(route.draft, edited)
        work.submitPlan(route, body, key)
        assertEquals(1, sent)
        assertFalse(api.restore().drafts.has(route.draft))
    }

    @Test
    fun confirmationSurvivesJournalWritesButKeepsNewEdits() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val receipt = job.adding(obj("version" to 3))
        val draft = planFields.associateWith { body.str(it) } + mapOf("_key" to key)
        // FieldModel.flush builds the record from a map. A journal write can
        // reorder its keys even when the technician changed nothing.
        work.saveDraft(route.draft, Record(draft))
        api.request = { _, _ ->
            work.saveDraft("another", obj("notes" to "Local only"))
            receipt
        }
        work.submitPlan(route, body, key)
        assertFalse(work.drafts.has(route.draft))
        assertEquals("Local only", work.drafts.obj("another").str("notes"))

        work.saveDraft(route.draft, Record(draft))
        api.request = { _, _ ->
            work.saveDraft(route.draft, Record(draft + ("summary" to "Newer edit")))
            receipt
        }
        try {
            work.submitPlan(route, body, key)
            fail("Cleared a newer follow-up")
        } catch (error: ServiceError) {
            assertEquals(PlanStrings.unconfirmed, error.message)
        }
        assertEquals("Newer edit", api.restore().drafts.obj(route.draft).str("summary"))
    }

    @Test
    fun migratesExplicitNullKeepingTheOriginalRetryAndConflicts() {
        val plan = obj("version" to 2, "asset" to JSONObject.NULL, "key" to key, "input" to body)
        val items =
            listOf(
                    plan,
                    plan,
                    plan.adding(obj("asset" to "")),
                    json(plan.toString()).apply { remove("asset") },
                )
                .map { obj("key" to "follow-up:$id", "value" to it.toString()) }
        val drafts = EarlierWork(emptyList(), items).mergeDrafts(obj())
        assertEquals(route, Route.fromDraft(route.draft))
        assertEquals(key, drafts.obj(route.draft).str("_key"))
        assertEquals(body.toString(), drafts.obj(route.draft).str("_fingerprint"))
        assertEquals(3, drafts.keys().asSequence().count { it.startsWith("earlier:") })
    }
}
