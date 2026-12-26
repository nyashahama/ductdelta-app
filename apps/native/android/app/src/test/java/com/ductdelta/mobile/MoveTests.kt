package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

private class OldPhone : EarlierSource {
    val owner = "#https%3A%2F%2Ffield.example.test#tech"
    val job = uuid7()
    var reads = 0
    var removals = 0
    var fail = true
    var removed = false
    var unscoped = false
    var otherServer = false

    override fun hasOtherServerWork(origin: String) = otherServer

    var events = emptyList<Record>()
    var failProbe = false
    var probes = 0

    override fun hasUnscopedWork(userID: String): Boolean {
        probes++
        assertEquals("tech", userID)
        if (failProbe) throw IOException()
        return unscoped
    }

    override fun read(owner: String): EarlierWork {
        reads++
        if (owner != this.owner || removed) return EarlierWork(emptyList(), emptyList(), owner)
        val row =
            obj(
                "id" to job,
                "resource_id" to job,
                "method" to "POST",
                "path" to "/v1/jobs",
                "status" to "syncing",
                "body_json" to obj("id" to job, "reported_fault" to "Noise").toString(),
            )
        return EarlierWork(
            listOf(row) + events,
            listOf(obj("key" to "new-job", "value" to obj("fault" to "Older work").toString())),
            owner,
        )
    }

    override fun bytes(file: EarlierFile): ByteArray? = null

    override fun finish(owner: String, work: EarlierWork) {
        assertEquals(this.owner, owner)
        assertEquals(job, work.changes.single().id)
        removals++
        if (fail) throw IOException()
        removed = true
    }
}

class MoveTests {
    @Test
    fun earlierServerReminderUsesNoAccountData() {
        val api = ServiceStub()
        val source = OldPhone()
        val work = Workspace(api.origin, api, api.storage, source)
        source.otherServer = true
        work.restore()
        assertTrue(work.serverChanged)
        assertEquals(0, source.reads)
        assertEquals(0, source.probes)
    }

    @Test
    fun moveReservesOriginalJobAndChosenSiteRevision() {
        val api = ServiceStub()
        val work = api.restore()
        val id = uuid7()
        val site = uuid7()
        val value =
            obj(
                "id" to id,
                "fault" to "Fan",
                "site" to
                    obj(
                        "kind" to "existing",
                        "id" to site,
                        "version" to 7,
                        "name" to "Clinic",
                        "address" to "Main",
                    ),
            )
        val note = obj("key" to "new-job", "value" to value.toString())
        val form =
            EarlierWork(emptyList(), listOf(note)).mergeDrafts(obj()).obj(Route(Page.NEW).draft)
        work.saveDraft(Route(Page.NEW).draft, form)
        val restored = api.restore()
        assertEquals(id, restored.newWorkID)
        val fields = restored.drafts.obj(Route(Page.NEW).draft)
        assertEquals(site, fields.str("siteId"))
        assertEquals("7", fields.str("siteVersion"))
        restored.saveDraft(
            Route(Page.NEW).draft,
            fields.adding(obj("fault" to "Fan stopped", "_newID" to uuid7())),
        )
        assertEquals(id, restored.newWorkID)
    }

    @Test
    fun earlierSafetyStopsApplyBeforeMoveAndSurviveOfflineStartup() = runBlocking {
        for (failProbe in listOf(false, true)) {
            val source = OldPhone()
            val service = ServiceStub()
            val account = service.restore().profile
            val visit = uuid7()
            val other = uuid7()
            val unaffected = uuid7()
            fun pending(id: String, kind: String, reason: String, state: String): Record {
                val body = event(id, kind, obj("for_card_seq" to 2, "reason" to reason)).obj("body")
                return obj(
                    "id" to uuid7(),
                    "resource_id" to id,
                    "method" to "POST",
                    "path" to "/v1/sessions/$id/events",
                    "status" to state,
                    "body_json" to body.toString(),
                )
            }
            source.events =
                listOf(
                    pending(visit, "skip", "unsafe", "pending"),
                    pending(other, "feedback", "unsafe_suggestion", "needs_attention"),
                    pending(unaffected, "skip", "no_tool", "syncing"),
                )
            source.failProbe = failProbe
            service.request = { path, _ ->
                assertEquals("/me", path)
                account
            }
            val work = Workspace(service.origin, service, service.storage, source)
            work.restore()
            assertTrue(work.displayVisit(obj("id" to visit)).rows("events").isEmpty())
            work.refreshAccount()
            assertEquals(failProbe, work.previous == null)
            assertEquals(0, source.removals)
            for (phone in listOf(work, service.restore())) {
                assertTrue(phone.queue.isEmpty())
                assertEquals(0, phone.drafts.length())
                for (id in listOf(visit, other)) {
                    assertTrue(phone.displayVisit(obj("id" to id)).rows("events").any(::safetyStop))
                }
                assertTrue(phone.displayVisit(obj("id" to unaffected)).rows("events").isEmpty())
            }
            val different = service.restore("other")
            assertTrue(different.displayVisit(obj("id" to visit)).rows("events").isEmpty())
        }
    }

    @Test
    fun earlierWarningCannotInspectBeforeVerificationOrSyncOnRetry() = runBlocking {
        val service = ServiceStub()
        val source = OldPhone()
        val account = service.restore().profile
        val work = Workspace(service.origin, service, service.storage, source)
        work.restore()
        source.unscoped = true
        assertEquals(0, source.probes)
        assertFalse(work.earlierClear)
        work.enqueue(listOf(event("visit", "note", obj("text" to "Do not send"))))
        service.request = { path, _ ->
            assertEquals("/me", path)
            account
        }
        work.refreshAccount()
        assertNotNull(work.previous)
        assertTrue(work.unscopedEarlier)
        assertFalse(work.earlierClear)
        source.removed = true
        work.retryEarlier()
        assertNull(work.previous)
        assertTrue(work.unscopedEarlier)
        assertFalse(work.earlierClear)
        source.failProbe = true
        work.retryEarlier()
        assertTrue(work.moveProblem.isNotEmpty())
        assertFalse(work.earlierClear)
        source.failProbe = false
        source.unscoped = false
        work.retryEarlier()
        assertTrue(work.earlierClear)
        assertFalse(work.unscopedEarlier)
        assertEquals(1, work.queue.size)
        assertEquals(0, source.removals)
        service.request = { path, _ ->
            assertEquals("/auth/sign-out", path)
            obj()
        }
        work.signOut()
        assertFalse(work.unscopedEarlier)
    }

    @Test
    fun onlyAfterVerificationAndConsentAndResumeInterruptedMove() = runBlocking {
        val service = ServiceStub()
        val source = OldPhone()
        val account = service.restore().profile
        val work = Workspace(service.origin, service, service.storage, source)
        work.restore()
        assertEquals(0, source.reads)
        work.saveDraft(Route(Page.NEW).draft, obj("fault" to "Newer work"))
        service.request = { path, _ ->
            assertEquals("/me", path)
            account
        }
        work.refreshAccount()
        assertEquals(source.job, work.previous?.changes?.first()?.id)
        assertTrue(work.queue.isEmpty())
        assertEquals(0, source.removals)
        work.moveEarlier()
        assertTrue(work.moveProblem.isNotEmpty())
        assertEquals(listOf(source.job), work.queue.map { it.id })
        assertEquals("Newer work", work.drafts.obj(Route(Page.NEW).draft).str("fault"))
        assertEquals(2, work.drafts.length())
        source.fail = false
        val restarted = Workspace(service.origin, service, service.storage, source)
        restarted.restore()
        restarted.refreshAccount()
        assertEquals(2, source.removals)
        assertNull(restarted.previous)
        assertEquals(listOf(source.job), restarted.queue.map { it.id })
        assertEquals(2, restarted.drafts.length())
        assertTrue(restarted.moveProblem.isEmpty())
        restarted.refreshAccount()
        assertEquals(2, source.removals)
    }

    @Test
    fun differentServerProfileCannotExposeEarlierWork() = runBlocking {
        val service = ServiceStub()
        val source = OldPhone()
        val account = service.restore().profile
        val work = Workspace(service.origin, service, service.storage, source)
        work.restore()
        service.request = { _, _ -> account.adding(obj("tenant" to obj("id" to "other"))) }
        try {
            work.refreshAccount()
            fail("Unexpected access")
        } catch (_: ServiceError) {}
        assertEquals(0, source.reads)
        assertFalse(work.signedIn)
        assertNull(work.previous)
    }
}
