package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class IssueTests {
    private val route = Route(Page.START,"job","unit",3)
    private val job = obj("id" to "job","status" to "open","assigned_to" to "tech","asset_id" to "unit","version" to 3)
    private val audio = byteArrayOf(4,8)
    private val photo = byteArrayOf(7,9)

    @Test fun failedTranscriptionReusesUploadAndNeedsReview() = runBlocking {
        val api = ServiceStub()
        val w = api.restore()
        w.store(route.path,job)
        w.stageMedia(route.draft,mapOf("symptom" to "Typed first"),audio,"issueAudio")
        var uploads = 0
        var attempts = 0
        api.put = { bytes,_ -> uploads++; assertArrayEquals(audio,bytes) }
        api.request = { path,body ->
            if (path == "/uploads") obj("key" to "voice")
            else {
                assertEquals("/jobs/job/symptom-transcript",path)
                assertEquals("voice",body?.str("audio_key"))
                if (++attempts == 1) throw IOException()
                obj("text" to " fan stopped ")
            }
        }
        try { w.transcribeIssue(route); fail() } catch (_:IOException) {}
        val restored = api.restore()
        assertEquals("voice",restored.drafts.obj(route.draft).str("pendingAudio"))
        restored.transcribeIssue(route)
        val fields = restored.drafts.obj(route.draft)
        assertEquals(1,uploads)
        assertEquals("Typed first",fields.str("symptom"))
        assertEquals("fan stopped",fields.str("transcript"))
        assertTrue(fields.str("issueAudio").isEmpty())
        try { restored.sendIssue(route,"Typed first") {}; fail() }
        catch (e:ServiceError) { assertTrue(e.message.orEmpty().contains("recording")) }
    }

    @Test fun photoOrderRestartAndLostStartKeepIdentity() = runBlocking {
        val api = ServiceStub()
        val w = api.restore()
        w.store(route.path,job)
        var fields = mapOf("symptom" to "Fan stopped")
        for (value in 1..3) fields = w.stageIssuePhoto(route,fields,byteArrayOf(value.toByte()))
        fields = removingPhoto(fields,"issuePhoto1")
        w.stageIssuePhoto(route,fields,byteArrayOf(4))
        val uploads = mutableListOf<Int>()
        val ids = mutableListOf<String>()
        var slots = 0
        api.put = { bytes,_ -> uploads.add(bytes[0].toInt()) }
        api.request = { path,body ->
            when (path) {
                "/uploads" -> obj("key" to "k" + (++slots))
                "/sessions" -> {
                    ids.add(body!!.id)
                    assertEquals(listOf("k1","k2","k3"),body.strings("photo_keys"))
                    if (ids.size == 1) throw IOException()
                    obj("session" to obj("id" to body.id,"job_id" to "job","status" to "active"))
                }
                else -> throw IOException()
            }
        }
        try { w.sendIssue(route,"Fan stopped") {}; fail() } catch (_:IOException) {}
        val restored = api.restore()
        val attempt = restored.sendIssue(route,"Fan stopped") {}
        assertEquals(listOf(1,3,4),uploads)
        assertEquals(listOf(attempt.id,attempt.id),ids)
        assertEquals(attempt.received,attempt.id)
    }

    @Test fun additionalObservationsMoveAsOneChangeSetAndSkipSharedPhotos() = runBlocking {
        val api = ServiceStub()
        val w = api.restore()
        var fields = w.stageIssuePhoto(route,mapOf("symptom" to "Noise"),photo)
        fields = w.stageIssuePhoto(route,fields + ("issuePhoto0" to "shared"),audio)
        w.stageIssuePhoto(route,fields + ("issuePhoto1" to "ready"),photo)
        val prior = obj("kind" to "symptom","payload" to obj("text" to "Old","photo_keys" to JSONArray(listOf("shared"))))
        val visit = obj("id" to "v","job_id" to "job","status" to "active","events" to JSONArray().put(prior))
        val rows = w.addObservations(route,visit,"Noise")
        assertEquals(3,rows.size)
        val restored = api.restore()
        assertFalse(restored.drafts.has(route.draft))
        assertEquals(listOf("note","photo","photo"),restored.queue.map { it.obj("body").str("kind") })
        assertEquals("ready",captureKey(rows[1]))
        assertArrayEquals(audio,restored.capture(rows[1]))
        assertArrayEquals(photo,restored.capture(rows[2]))
    }
}
