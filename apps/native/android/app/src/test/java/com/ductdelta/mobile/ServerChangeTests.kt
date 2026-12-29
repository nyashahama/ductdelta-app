package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class ServerChangeTests {
    private val other = "https://other.example.test"
    private val email = "tech@example.test"

    private class ServerLogin(service: ServiceStub, profile: Record) : Transport by service {
        val requests = mutableListOf<String>()
        val account =
            profile.adding(
                obj(
                    "token" to "new",
                    "user" to profile.obj("user").adding(obj("email" to "tech@example.test")),
                )
            )

        override suspend fun send(
            path: String,
            method: String,
            token: String,
            body: Record?,
            key: String,
            version: Int,
        ): Record {
            if (path == "/auth/sign-out") {
                assertEquals("new", token)
                return obj()
            }
            assertEquals("", token)
            assertFalse(body?.has("device_proof") == true)
            requests.add(path)
            return if (path == "/auth/email/verify") account.adding(obj()) else obj()
        }
    }

    @Test
    fun recoveryIsAnonymousAndScopedToTheOriginalOwner() = runBlocking {
        val service = ServiceStub()
        val original = service.restore()
        val storage = service.storage
        val api = ServerLogin(service, original.profile)
        storage.save(
            "proof",
            obj("origin" to service.origin, "email" to email, "device_proof" to "original-proof"),
        )
        original.saveDraft("draft", obj("note" to "Saved locally"))
        original.store(
            "/jobs/job",
            obj("id" to "job", "status" to "open", "assigned_to" to "tech", "version" to 1),
        )
        assertEquals("job", original.cached("/jobs/job").id)
        fun open(origin: String) = Workspace(origin, api, storage).apply { restore() }
        val changed = open(other)
        assertTrue(changed.serverChanged)
        assertTrue(
            changed.profile.length() == 0 && changed.drafts.length() == 0 && changed.queue.isEmpty()
        )
        assertNull(storage.read("credentials"))
        assertNull(storage.read("proof"))
        val restart = open(other)
        assertTrue(restart.serverChanged)
        restart.authenticate(email)
        assertTrue(restart.serverChanged)
        restart.authenticate(email, "123456")
        assertEquals(listOf("/auth/email/start", "/auth/email/verify"), api.requests)
        assertTrue(restart.signedIn)
        assertFalse(restart.serverChanged)
        assertEquals(0, restart.drafts.length())
        restart.signOut()
        assertTrue(open(other).serverChanged)
        val restored = open(service.origin)
        assertFalse(restored.serverChanged)
        assertFalse(restored.signedIn)
        restored.authenticate(email, "123456")
        assertEquals("Saved locally", restored.drafts.obj("draft").str("note"))
        assertEquals(0, restored.cached("/jobs/job").length())
        restored.signOut()
        assertFalse(open(other).serverChanged)
    }

    @Test
    fun cleanupRestartRemembersIssuerWithoutKeepingBearer() = runBlocking {
        val service = ServiceStub()
        val api = ServerLogin(service, service.restore().profile)
        val blocked =
            object : Storage by service.storage {
                override fun clear(scope: String) {
                    throw IOException("Cache unavailable")
                }
            }
        val changed = Workspace(other, api, blocked)
        assertTrue(runCatching { changed.restore() }.isFailure)
        assertTrue(changed.cleanupRequired)
        assertTrue(service.storage.record("credentials").str("token").isEmpty())
        assertTrue(runCatching { changed.authenticate(email) }.isFailure)
        assertTrue(api.requests.isEmpty())
        val retry = Workspace(other, api, service.storage).apply { restore() }
        assertTrue(retry.serverChanged)
        assertFalse(retry.cleanupRequired)
        val clean = Workspace(other, api, service.storage).apply { restore() }
        assertFalse(clean.serverChanged)
    }

    @Test
    fun signedOutRestartFindsAQueueWithoutAProfile() = runBlocking {
        val service = ServiceStub()
        val original = service.restore()
        val note = event("visit", "note", obj("text" to "Protected note"))
        original.enqueue(listOf(note))
        service.request = { _, _ -> throw ServiceError(401, "Expired") }
        assertTrue(runCatching { original.request("/me") }.isFailure)
        assertNull(service.storage.read("credentials"))
        val changed = Workspace(other, service, service.storage).apply { restore() }
        assertTrue(changed.serverChanged)
        assertTrue(changed.queue.isEmpty())
        assertEquals(note.id, service.restore().queue.firstOrNull()?.id)
    }
}
