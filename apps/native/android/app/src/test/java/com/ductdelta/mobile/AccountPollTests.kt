package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class AccountPollTests {
    @Test
    fun aTapCanSupersedeAPollWithoutLosingAnOfflineNote() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val note = event("visit", "note", obj("text" to "Damper closed"))
        work.enqueue(listOf(note))
        val release = CompletableDeferred<Unit>()
        val paths = mutableListOf<String>()
        var sameScreen = true
        api.request = { path, _ ->
            paths.add(path)
            release.await()
            work.profile
        }
        val first = async(start = CoroutineStart.UNDISPATCHED) {
            runCatching { work.pollAccount { sameScreen } }
        }
        assertEquals(listOf("/me"), paths)
        assertFalse(work.pollAccount { true })
        sameScreen = false
        release.complete(Unit)
        assertFalse(first.await().getOrDefault(false))
        assertEquals(listOf("/me"), paths)
        assertEquals(listOf(note.id), work.queue.map { it.id })
        assertFalse(work.queue.single().flag("awaiting_confirmation"))
    }

    @Test
    fun revocationAndRequiredUpdatesTakeEffectAfterNavigation() = runBlocking {
        for (status in listOf(401, 426)) {
            val api = ServiceStub()
            val work = api.restore()
            runCatching { work.request("/me") }
            assertTrue(work.offline)
            var current = true
            api.request = { path, _ ->
                assertEquals("/me", path)
                current = false
                throw ServiceError(status, "Review access")
            }
            val error = runCatching { work.pollAccount { current } }.exceptionOrNull()
            assertEquals(status, (error as ServiceError).status)
            assertEquals(status == 426, work.updateRequired)
            assertEquals(status == 426, work.signedIn)
        }
    }

    @Test
    fun afterAnOfflinePollTheNextCheckCanRetryTheOriginalChange() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val note = event("visit", "note", obj("text" to "Damper closed"))
        work.enqueue(listOf(note))
        assertTrue(runCatching { work.pollAccount { true } }.isFailure)
        assertTrue(work.offline)
        assertFalse(work.pollAccount { false })
        assertFalse(work.queue.single().flag("awaiting_confirmation"))
        val paths = mutableListOf<String>()
        api.request = { path, body ->
            paths.add(path)
            if (path == "/me") work.profile
            else {
                assertEquals(note.id, body?.rows("mutations")?.single()?.id)
                obj("results" to org.json.JSONArray())
            }
        }
        assertTrue(work.pollAccount { true })
        assertEquals(listOf("/me", "/sync"), paths)
        assertTrue(work.queue.single().flag("awaiting_confirmation"))
    }

    @Test
    fun lateAccountResponseCannotReplaceANewerProfile() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val release = CompletableDeferred<Unit>()
        api.request = { _, _ ->
            val original = work.profile
            release.await()
            original
        }
        val earlier = async(start = CoroutineStart.UNDISPATCHED) {
            runCatching { work.refreshAccount() }
        }
        api.request = { _, _ -> work.profile.adding(obj("tenant" to obj("id" to "team", "name" to "Newer"))) }
        work.refreshAccount()
        release.complete(Unit)
        earlier.await()
        assertEquals("Newer", work.profile.obj("tenant").str("name"))
    }

    @Test
    fun oldAccountFailureCannotMarkANewerSessionCheckOffline() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val release = CompletableDeferred<Unit>()
        api.request = { _, _ ->
            release.await()
            throw IOException()
        }
        val earlier = async(start = CoroutineStart.UNDISPATCHED) {
            runCatching { work.refreshAccount() }
        }
        api.request = { _, _ -> work.profile }
        work.refreshAccount()
        release.complete(Unit)
        earlier.await()
        assertFalse(work.offline)
    }
}
