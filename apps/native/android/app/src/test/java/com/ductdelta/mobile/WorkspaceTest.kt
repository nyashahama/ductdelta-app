package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

internal class MemoryStore : Storage {
    val records = mutableMapOf<String, ByteArray>()

    override fun write(key: String, bytes: ByteArray?) {
        if (bytes == null) records.remove(key) else records[key] = bytes
    }

    override fun read(key: String) = records[key]

    override fun clear(scope: String) {
        records.keys.removeAll { it == scope || it.startsWith("$scope\n") }
    }
}

internal class ServiceStub : Transport {
    val origin = "https://field.example.test"
    val storage = MemoryStore()
    var inspect: (String, String, Int) -> Unit = { _, _, _ -> }
    var request: suspend (String, Record?) -> Record = { _, _ -> throw IOException() }
    var stream: suspend (String, Int, suspend (String) -> Unit) -> Unit = { _, _, _ ->
        error("Unexpected stream")
    }

    override suspend fun follow(
        id: String,
        after: Int,
        token: String,
        progress: suspend (String) -> Unit,
    ) {
        assertEquals("test", token)
        stream(id, after, progress)
    }

    override suspend fun send(
        path: String,
        method: String,
        token: String,
        body: Record?,
        key: String,
        version: Int,
    ): Record {
        assertEquals("test", token)
        inspect(method, key, version)
        return request(path, body)
    }

    var fetch: suspend (String, String) -> ByteArray = { _, _ -> error("Unexpected download") }

    override suspend fun download(address: String, token: String) = fetch(address, token)

    var put: (ByteArray, Record) -> Unit = { _, _ -> error("Unexpected upload") }

    override suspend fun upload(bytes: ByteArray, slot: Record) = put(bytes, slot)

    fun restore(user: String = "tech", role: String = "tech"): Workspace {
        storage.save(
            "credentials",
            obj(
                "origin" to origin,
                "token" to "test",
                "expires_at" to "2099-01-01T00:00:00Z",
                "tenant" to obj("id" to "team"),
                "user" to obj("id" to user, "role" to role, "active" to true),
            ),
        )
        return Workspace(origin, this, storage).apply { restore() }
    }
}

class WorkspaceTest {
    private val symptom =
        obj("kind" to "symptom", "id" to "symptom", "seq" to 1, "payload" to obj("text" to "Noise"))
    private val visit =
        obj(
            "id" to "v",
            "job_id" to "job",
            "status" to "active",
            "events" to JSONArray().put(symptom),
        )

    @Test
    fun localSafetyHoldSurvivesDiscardAndStaleServerRead() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        work.store("/sessions/v", visit)
        work.enqueue(
            listOf(
                event(
                    "v",
                    "feedback",
                    obj(
                        "for_card_seq" to 2,
                        "reason" to "unsafe_suggestion",
                        "request_alternative" to false,
                    ),
                )
            )
        )
        work.discard("v")
        val again = service.restore()
        service.request = { _, _ -> visit }
        val stale = again.get("/sessions/v")
        assertTrue(again.displayVisit(stale).rows("events").any(::safetyStop))
        assertFalse(
            again
                .displayVisit(stale.adding(obj("id" to "different")))
                .rows("events")
                .any(::safetyStop)
        )
        val other = service.restore("other")
        assertFalse(other.displayVisit(stale).rows("events").any(::safetyStop))
    }

    @Test
    fun incompleteVisitGetsOneRecoveryRead() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        var attempts = 0
        service.request = { path, _ ->
            assertEquals("/sessions/v", path)
            attempts++
            val next =
                obj(
                    "id" to "card",
                    "seq" to 2,
                    "kind" to "step_card",
                    "payload" to obj("step_number" to 1),
                )
            visit.adding(obj("step_count" to 2, "events" to JSONArray(listOf(symptom, next))))
        }
        assertTrue(missingStep(work.get("/sessions/v")))
        assertEquals(2, attempts)
    }

    @Test
    fun unrelatedReceiptsNeverClearOrPublishNotes() = runBlocking {
        val service = ServiceStub()
        val workspace = service.restore()
        val note = event("v", "note", obj("text" to "Check panel"))
        workspace.enqueue(listOf(note))
        val answer =
            note.obj("body").adding(obj("seq" to 2, "actor" to "tech", "actor_user_id" to "tech"))
        for (response in
            listOf(
                answer.adding(obj("actor" to "system")),
                answer.adding(obj("actor_user_id" to "another")),
                answer,
            )) {
            service.request = { _, _ ->
                val body =
                    obj(
                        "session" to visit,
                        "event" to response,
                        "card" to obj("seq" to (if (response === answer) 2 else 3)),
                    )
                obj(
                    "results" to
                        JSONArray().put(obj("id" to note.id, "status" to 201, "body" to body))
                )
            }
            workspace.sync()
            assertEquals(note.id, workspace.queue.firstOrNull()?.id)
            assertEquals(0, workspace.cached("/sessions/v").length())
        }
    }

    @Test
    fun deferredSpeechCannotStarveAnotherChange() = runBlocking {
        val service = ServiceStub()
        val rows = List(101) { event("v", "audio", obj("key" to "test", "duration_ms" to 1000)) }
        val w = service.restore()
        val note = event("v", "note", obj("text" to "Typed follow-up"))
        w.enqueue(rows + note)
        var batches = 0
        service.request = { _, body ->
            assertTrue(++batches < 7)
            val sent = body?.rows("mutations").orEmpty()
            assertFalse(sent.any { it.has("speech_after") })
            val results =
                sent.map {
                    if (it.id == note.id)
                        obj(
                            "id" to note.id,
                            "status" to 201,
                            "body" to
                                obj(
                                    "session" to visit,
                                    "event" to
                                        note
                                            .obj("body")
                                            .adding(obj("seq" to 103, "actor" to "tech")),
                                ),
                        )
                    else
                        obj(
                            "id" to it.id,
                            "status" to 503,
                            "problem" to
                                obj(
                                    "code" to "degraded",
                                    "degraded_features" to JSONArray().put("typed_input"),
                                ),
                        )
                }
            obj("results" to JSONArray(results))
        }
        w.sync()
        assertEquals(5, batches)
        assertEquals(101, w.queue.size)
        assertTrue(w.queue.all { it.int("speech_after") > 0 })
        assertTrue(sendable(w.queue).isEmpty())
        val more = event("v", "answer", obj("text" to "No"))
        assertEquals(more.id, sendable(w.queue + more).first().id)
    }

    @Test
    fun helpRetainsOnlyMyConfirmedAnswersUntilRefusal() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        val path = "/sessions/v/help"
        val answer =
            obj(
                "id" to "reply",
                "requested_by" to "tech",
                "session_id" to "v",
                "status" to "answered",
                "reply" to "Check the serial",
            )
        val items =
            listOf(
                answer,
                answer.adding(obj("session_id" to "other")),
                answer.adding(obj("requested_by" to "other")),
                answer.adding(obj("status" to "acknowledged")),
                answer.adding(obj("reply" to " ")),
            )
        service.request = { _, _ ->
            obj(
                "recipients" to JSONArray().put(obj("id" to "lead")),
                "active" to true,
                "requests" to JSONArray(items),
            )
        }
        assertTrue(w.get(path).flag("active"))
        for (url in
            listOf(
                "/help",
                "/help?offset=20",
                "/help/id",
                "/auth/sessions",
                "/jobs/job/follow-up",
            )) {
            w.get(url)
            assertEquals(url, 0, w.cached(url).length())
        }
        service.request = { _, _ -> throw IOException() }
        val saved = w.get(path)
        assertTrue(saved.flag("saved"))
        assertFalse(saved.flag("active"))
        assertTrue(saved.rows("recipients").isEmpty())
        assertEquals(listOf("reply"), saved.rows("requests").map { it.id })
        service.request = { _, _ -> throw ServiceError(403, "Access removed") }
        assertTrue(runCatching { w.get("/jobs/job") }.isFailure)
        assertEquals(0, w.cached(path).length())
    }

    @Test
    fun recoverLostStartOnlyForTheReviewedUnit() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        val original =
            obj(
                "id" to "job",
                "asset_id" to "unit",
                "status" to "open",
                "assigned_to" to "tech",
                "version" to 1,
            )
        w.store("/jobs/job", original)
        val first = diagnosisRequest("job", "unit", "Rattle", listOf("photo"), obj())
        assertEquals(first.id, diagnosisRequest("job", "unit", "Rattle", listOf("photo"), first).id)
        assertNotEquals(
            first.id,
            diagnosisRequest("job", "unit", "No power", listOf("photo"), first).id,
        )
        assertNotEquals(
            first.id,
            diagnosisRequest("job", "unit2", "Rattle", listOf("photo"), first).id,
        )
        val linked = original.adding(obj("session" to visit.adding(obj("id" to first.id))))
        service.request = { path, _ -> if (path == "/sessions") throw IOException() else linked }
        assertEquals(first.id, w.beginDiagnosis(first))
        assertEquals(first.id, w.cached("/jobs/job").obj("session").id)
        w.store("/jobs/job", original)
        service.request = { path, _ ->
            if (path == "/sessions") throw IOException()
            linked.adding(obj("asset_id" to "another"))
        }
        assertTrue(runCatching { w.beginDiagnosis(first) }.isFailure)
    }

    @Test
    fun streamInvalidatesOnlyTheVisibleVisit() = runBlocking {
        val service = ServiceStub()
        val workspace = service.restore()
        service.stream = { id, cursor, report ->
            assertEquals("v", id)
            assertEquals(1, cursor)
            report("reading_pages")
        }
        service.request = { path, _ ->
            assertEquals("/sessions/v", path)
            visit.adding(
                obj("events" to JSONArray().put(symptom).put(obj("kind" to "error", "seq" to 2)))
            )
        }
        var stage = ""
        val log = mutableListOf<Int>()
        workspace.observeVisit("v", "job", visit, { stage = it }) {
            log.add(it.rows("events").size)
        }
        assertEquals("reading_pages", stage)
        assertEquals(listOf(1, 2), log)
        workspace.observeVisit("v", "wrong", visit, { fail() }) { fail() }
    }

    @Test
    fun saveBeforeAckAndKeepSafetyStopOnRestart() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        w.store("/sessions/v", visit)
        val row = event("v", "skip", obj("for_card_seq" to 2, "reason" to "unsafe"))
        w.enqueue(listOf(row))
        val answer = row.obj("body").adding(obj("seq" to 3, "actor" to "tech"))
        service.request = { path, _ ->
            assertEquals("/sync", path)
            val body = obj("session" to visit, "event" to answer)
            obj("results" to JSONArray().put(obj("id" to row.id, "status" to 201, "body" to body)))
        }
        w.sync()
        assertTrue(w.queue.isEmpty())
        service.request = { _, _ -> throw IOException() }
        val restarted = service.restore()
        assertTrue(restarted.get("/sessions/v").rows("events").any(::safetyStop))
        assertTrue(restarted.offline)
    }

    @Test
    fun unsupportedVersionFreezesAllReplayAcrossRestarts() = runBlocking {
        val service = ServiceStub()
        val first = service.restore()
        first.enqueue(listOf(event("v", "note", obj("text" to "Before update"))))
        val profile = first.profile
        service.request = { _, _ -> throw ServiceError(426, "Update required") }
        assertTrue(runCatching { first.sync() }.isFailure)
        val restarted = Workspace(service.origin, service, service.storage).apply { restore() }
        assertTrue(restarted.updateRequired)
        var requests = 0
        service.request = { path, _ ->
            requests++
            assertEquals("/me", path)
            profile
        }
        runCatching { restarted.sync() }
        assertEquals(0, requests)
        assertEquals(1, restarted.queue.size)
        restarted.refreshAccount()
        assertFalse(restarted.updateRequired)
        assertEquals(1, requests)
    }

    @Test
    fun respectServerRetryDelayEvenAfterRestore() = runBlocking {
        val service = ServiceStub()
        val first = service.restore()
        val original = event("v", "note", obj("text" to "waiting"))
        first.enqueue(listOf(original))
        var calls = 0
        service.request = { _, _ ->
            calls++
            throw ServiceError(429, "Rate limit", 120)
        }
        assertTrue(runCatching { first.sync() }.isFailure)
        val restart = service.restore()
        restart.sync()
        assertEquals(1, calls)
        assertEquals(original.id, restart.queue.single().id)
        assertTrue(restart.retryIn() in 115..120)
    }

    @Test
    fun unsentWorkIsIsolatedAndRevocationRemovesCachedContent() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        w.saveDraft("draft", obj("note" to "synthetic"))
        w.store("/sessions/v", visit)
        w.enqueue(listOf(event("v", "note", obj("text" to "Test"))))
        service.request = { _, _ -> throw ServiceError(401, "Expired") }
        assertTrue(runCatching { w.get("/sessions/v") }.isFailure)
        assertFalse(w.signedIn)
        val next = service.restore("other")
        assertTrue(next.queue.isEmpty())
        assertEquals(0, next.drafts.length())
        val restored = service.restore()
        assertEquals(1, restored.queue.size)
        assertEquals("synthetic", restored.drafts.obj("draft").str("note"))
        assertEquals(0, restored.cached("/sessions/v").length())
        restored.signOut()
        assertTrue(service.restore().queue.isEmpty())
    }
}
