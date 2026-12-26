package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

private class CleanupStorage(private val base: MemoryStore) : Storage {
    var failFirstMarker = false
    var markerWrites = 0
    var blockedFolder: String? = null

    override fun read(key: String) = base.read(key)

    override fun write(key: String, bytes: ByteArray?) {
        if (key == "credentials" && bytes != null && json(bytes.decodeToString()).has("cleanup")) {
            markerWrites++
            if (failFirstMarker && markerWrites == 1) throw IOException("Marker write failed")
        }
        base.write(key, bytes)
    }

    override fun clear(scope: String) {
        if (scope == blockedFolder) throw IOException("Folder unavailable")
        base.clear(scope)
    }
}

class SessionFailureTests {
    @Test
    fun signOutRetriesCleanupMarker() = runBlocking {
        val service = ServiceStub()
        val storage = CleanupStorage(service.storage)
        service.restore()
        val work = Workspace(service.origin, service, storage).apply { restore() }
        work.saveDraft("draft", obj("note" to "Remove on sign-out"))
        storage.failFirstMarker = true
        try {
            work.signOut()
        } catch (_: IOException) {}
        assertFalse(work.signedIn)
        assertEquals(2, storage.markerWrites)
        assertTrue(storage.record("credentials").str("token").isEmpty())
        val restart = Workspace(service.origin, service, service.storage).apply { restore() }
        assertFalse(restart.signedIn)
        assertNull(service.storage.read("credentials"))
        assertEquals(0, service.restore().drafts.length())
    }

    @Test
    fun failedCleanupBlocksLoginUntilRetry() = runBlocking {
        val service = ServiceStub()
        val storage = CleanupStorage(service.storage)
        val profile = service.restore().profile
        val email = "tech@example.test"
        val logins = mutableListOf<String>()
        // ServiceStub requires the existing bearer. Login requests must be anonymous.
        val api =
            object : Transport by service {
                override suspend fun send(
                    path: String,
                    method: String,
                    token: String,
                    body: Record?,
                    key: String,
                    version: Int,
                ): Record {
                    if (path == "/auth/sign-out") return obj()
                    assertEquals("", token)
                    logins.add(path)
                    if (path != "/auth/email/verify") return obj()
                    return profile.adding(
                        obj("user" to profile.obj("user").adding(obj("email" to email)))
                    )
                }
            }
        val work = Workspace(service.origin, api, storage).apply { restore() }
        work.saveDraft("draft", obj("note" to "Remove on sign-out"))
        val folder = profileScope(service.origin, profile)
        storage.blockedFolder = folder
        assertTrue(runCatching { work.signOut() }.isFailure)
        assertFalse(work.signedIn)
        for (code in listOf("", "123456")) {
            assertTrue(runCatching { work.authenticate(email, code) }.isFailure)
        }
        assertTrue(logins.isEmpty())
        assertFalse(work.signedIn)
        assertEquals(folder, storage.record("credentials").str("cleanup"))
        storage.blockedFolder = null
        work.restore()
        assertNull(storage.read("credentials"))
        work.authenticate(email, "123456")
        assertEquals(listOf("/auth/email/verify"), logins)
        assertTrue(work.signedIn)
        assertEquals(0, work.drafts.length())
    }

    private suspend fun deniedStream(service: ServiceStub, status: Int): Workspace {
        val work = service.restore()
        val symptom =
            obj("kind" to "symptom", "seq" to 1, "id" to "s", "payload" to obj("text" to "Noise"))
        val visit =
            obj(
                "id" to "v",
                "job_id" to "job",
                "status" to "active",
                "events" to JSONArray().put(symptom),
            )
        work.store("/sessions/v", visit)
        assertEquals("v", work.cached("/sessions/v").id)
        work.saveDraft("draft", obj("note" to "Check panel"))
        var streams = 0
        var reads = 0
        var updates = 0
        service.stream = { id, cursor, _ ->
            streams++
            assertEquals("v", id)
            assertEquals(1, cursor)
            throw ServiceError(status, "Access denied")
        }
        service.request = { _, _ ->
            reads++
            throw IOException("Offline")
        }
        try {
            work.observeVisit("v", "job", visit, { fail() }) { updates++ }
        } catch (issue: ServiceError) {
            assertEquals(status, issue.status)
        }
        assertEquals(1, streams)
        assertEquals(0, reads)
        assertEquals(1, updates)
        return work
    }

    @Test
    fun stream401LocksAndKeepsDraft() = runBlocking {
        val service = ServiceStub()
        val work = deniedStream(service, 401)
        assertFalse(work.signedIn)
        assertEquals(0, work.drafts.length())
        assertNull(service.storage.read("credentials"))
        val owner = service.restore()
        assertEquals("Check panel", owner.drafts.obj("draft").str("note"))
        assertEquals(0, owner.cached("/sessions/v").length())
    }

    @Test
    fun stream426PersistsAcrossRestart() = runBlocking {
        val service = ServiceStub()
        val work = deniedStream(service, 426)
        assertTrue(work.updateRequired)
        val restart = Workspace(service.origin, service, service.storage).apply { restore() }
        assertTrue(restart.updateRequired)
        assertEquals("Check panel", restart.drafts.obj("draft").str("note"))
    }
}
