package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test
import kotlinx.coroutines.runBlocking
import java.io.IOException

private class OldPhone:EarlierSource {
    val owner = "#https%3A%2F%2Ffield.example.test#tech"
    val job = uuid7()
    var reads = 0
    var removals = 0
    var fail = true
    var removed = false
    override fun read(owner:String):EarlierWork {
        reads++
        if (owner != this.owner || removed) return EarlierWork(emptyList(),emptyList(),owner)
        val row = obj("id" to job,"resource_id" to job,"method" to "POST","path" to "/v1/jobs","status" to "syncing",
            "body_json" to obj("id" to job,"reported_fault" to "Noise").toString())
        return EarlierWork(listOf(row),listOf(obj("key" to "new-job","value" to obj("fault" to "Older work").toString())),owner)
    }
    override fun bytes(file:EarlierFile):ByteArray? = null
    override fun finish(owner:String,work:EarlierWork) {
        assertEquals(this.owner,owner)
        assertEquals(job,work.changes.single().id)
        removals++
        if (fail) throw IOException()
        removed = true
    }
}

class MoveTests {
    @Test fun onlyAfterVerificationAndConsentAndResumeInterruptedMove() = runBlocking {
        val service = ServiceStub()
        val source = OldPhone()
        val account = service.restore().profile
        val work = Workspace(service.origin,service,service.storage,source)
        work.restore()
        assertEquals(0,source.reads)
        work.saveDraft(Route(Page.NEW).draft,obj("fault" to "Newer work"))
        service.request = { path,_ -> assertEquals("/me",path); account }
        work.refreshAccount()
        assertEquals(source.job,work.previous?.changes?.first()?.id)
        assertTrue(work.queue.isEmpty())
        assertEquals(0,source.removals)
        work.moveEarlier()
        assertTrue(work.moveProblem.isNotEmpty())
        assertEquals(listOf(source.job),work.queue.map { it.id })
        assertEquals("Newer work",work.drafts.obj(Route(Page.NEW).draft).str("fault"))
        assertEquals(2,work.drafts.length())
        source.fail = false
        val restarted = Workspace(service.origin,service,service.storage,source)
        restarted.restore()
        restarted.refreshAccount()
        assertEquals(2,source.removals)
        assertNull(restarted.previous)
        assertEquals(listOf(source.job),restarted.queue.map { it.id })
        assertEquals(2,restarted.drafts.length())
        assertTrue(restarted.moveProblem.isEmpty())
        restarted.refreshAccount()
        assertEquals(2,source.removals)
    }

    @Test fun differentServerProfileCannotExposeEarlierWork() = runBlocking {
        val service = ServiceStub()
        val source = OldPhone()
        val account = service.restore().profile
        val work = Workspace(service.origin,service,service.storage,source)
        work.restore()
        service.request = { _,_ -> account.adding(obj("tenant" to obj("id" to "other"))) }
        try { work.refreshAccount(); fail("Unexpected access") } catch (_: ServiceError) {}
        assertEquals(0,source.reads)
        assertFalse(work.signedIn)
        assertNull(work.previous)
    }
}
