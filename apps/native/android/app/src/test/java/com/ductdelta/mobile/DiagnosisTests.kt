package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DiagnosisTests {
    private val job =
        obj(
            "id" to "job",
            "assigned_to" to "tech",
            "asset_id" to "unit",
            "status" to "open",
            "version" to 1,
        )
    private val request =
        diagnosisRequest("job", "unit", "Fan stopped", listOf("photo"), obj(), audio = "audio")
    private val session = obj("id" to request.id, "job_id" to "job", "status" to "active")

    private suspend fun refused(work: Workspace) {
        try {
            work.beginDiagnosis(request)
            fail("Accepted an unrelated diagnosis")
        } catch (failure: ServiceError) {
            assertEquals(409, failure.status)
        }
    }

    @Test
    fun onlyAnExplicitAssignmentAllowsFieldWorkForAnyRole() = runBlocking {
        for (role in listOf("tech", "lead", "admin")) {
            val api = ServiceStub()
            val work = api.restore(role = role)
            api.request = { _, _ -> error("Sent before checking assignment") }
            for (owner in listOf(JSONObject.NULL, "", "other")) {
                work.store("/jobs/job", job.adding(obj("assigned_to" to owner)))
                refused(work)
            }
            work.checkJob(job, "job", "unit")
        }
    }

    @Test
    fun recoveryChecksTheVisitBeforeReplacingTheSavedJob() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store("/jobs/job", job)
        val fresh = job.adding(obj("status" to "in_progress", "version" to 2, "session" to session))
        for (update in
            listOf(
                obj("assigned_to" to JSONObject.NULL),
                obj("session" to session.adding(obj("status" to "abandoned"))),
                obj("session" to session.adding(obj("equipment_at_start" to obj("id" to "other")))),
            )) {
            api.request = { path, _ ->
                if (path == "/sessions") throw IOException()
                fresh.adding(update)
            }
            refused(work)
            assertEquals(1, work.cached("/jobs/job").int("version"))
        }
        val comparison = session.adding(obj("id" to "second", "status" to "concluded"))
        api.request = { path, _ ->
            if (path == "/sessions") throw IOException()
            fresh.adding(obj("session" to comparison))
        }
        assertEquals("second", work.beginDiagnosis(request))
        assertEquals(0, work.cached("/sessions/${request.id}").length())
    }

    @Test
    fun lateStartsCannotReplaceANewerVisitOrReviveAnEndedOne() = runBlocking {
        for (recover in listOf(false, true)) {
            for (update in
                listOf(
                    obj("session" to session.adding(obj("id" to "newer"))),
                    obj("ended_diagnoses" to JSONArray().put(session)),
                    obj("assigned_to" to "other"),
                )) {
                val api = ServiceStub()
                val work = api.restore()
                work.store("/jobs/job", job)
                val latest = job.adding(obj("version" to 3)).adding(update)
                val fresh = job.adding(obj("version" to 2, "session" to session))
                api.request = { path, _ ->
                    if (recover && path == "/sessions") throw IOException()
                    work.store("/jobs/job", latest)
                    if (recover) fresh else obj("session" to session)
                }
                refused(work)
                assertEquals(0, work.cached("/sessions/${request.id}").length())
                assertEquals(latest.obj("session").id, work.cached("/jobs/job").obj("session").id)
            }
        }
    }

    @Test
    fun newStartRequiresTheSubmittedSymptomAndAttachmentsWhenReturned() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store("/jobs/job", job)
        val payload =
            obj(
                "v" to 1,
                "text" to "Fan stopped",
                "source" to "voice",
                "audio_key" to "audio",
                "photo_keys" to JSONArray().put("photo"),
            )
        val issue =
            obj(
                "id" to "issue",
                "kind" to "symptom",
                "seq" to 1,
                "actor" to "tech",
                "actor_user_id" to "tech",
                "payload" to payload,
            )
        for (update in
            listOf(
                obj("actor_user_id" to "other"),
                obj("kind" to "note"),
                obj("seq" to 2),
                obj("payload" to payload.adding(obj("text" to "Other"))),
                obj("payload" to payload.adding(obj("audio_key" to "other"))),
                obj("payload" to payload.adding(obj("photo_keys" to JSONArray()))),
            )) {
            api.request = { _, _ -> obj("session" to session, "event" to issue.adding(update)) }
            refused(work)
            assertEquals(0, work.cached("/sessions/${session.id}").length())
        }
        api.request = { _, _ -> obj("session" to session, "event" to issue) }
        assertEquals(session.id, work.beginDiagnosis(request))
        assertEquals(
            listOf("issue"),
            work.cached("/sessions/${session.id}").rows("events").map { it.id },
        )
    }
}
