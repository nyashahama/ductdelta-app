package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import java.io.IOException

class EvidenceTests {
    private val photo = "/v1/sessions/visit/events/symptom/photos/1"
    private val second = "/v1/sessions/visit/events/symptom/photos/2"
    @Test fun previewsRequireAccessOnEveryOpenAndAreNeverSaved() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        var downloads = 0
        service.fetch = { _,_ -> downloads++; byteArrayOf(-1,-40,-1,downloads.toByte(),-1,-39) }
        w.store("/sessions/visit",obj("id" to "visit","job_id" to "job"))
        val one = w.image(photo)
        val two = w.image(second)
        assertFalse(one.contentEquals(two))
        assertFalse(one.contentEquals(w.image(photo)))
        assertFalse(service.storage.records.values.any { it.contentEquals(one) || it.contentEquals(two) })
        assertFalse(one.contentEquals(w.image(photo)))
        assertEquals(4,downloads)
        service.request = { _,_ -> throw ServiceError(403,"No access") }
        try { w.get("/sessions/visit"); fail() } catch (_:ServiceError) {}
        val reopened = service.restore()
        service.fetch = { _,_ -> throw IOException() }
        try { reopened.image(photo); fail("A refused photo was returned") } catch (_:IOException) {}
        assertFalse(service.storage.records.values.any { it.contentEquals(one) || it.contentEquals(two) })
    }
    @Test fun signedURLNeverCarriesBearerAndOnlyInternalRefusalsExpireLogin() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        service.fetch = { _,token -> assertTrue(token.isEmpty()); throw ServiceError(401,"Expired object URL") }
        try { w.image("https://images.example.test/p"); fail() } catch (_:ServiceError) {}
        assertTrue(w.signedIn)
        service.fetch = { _,token -> assertEquals("test",token); throw ServiceError(401,"Sign in again") }
        try { w.image(photo); fail() } catch (_:ServiceError) {}
        assertFalse(w.signedIn)
    }
    @Test fun replyDelayKeepsPreviewsInMemoryOnly() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        var calls = 0
        service.fetch = { _,_ ->
            if (++calls == 1) throw ServiceError(429,"Wait",1)
            byteArrayOf(1,2)
        }
        val data = w.image("/v1/assets/v/nameplate")
        assertEquals(2,calls)
        assertFalse(service.storage.records.values.any { it.contentEquals(data) })
    }

    @Test fun evidenceCountLimits() {
        fun item(kind:String,n:Int) = obj("kind" to kind,"payload" to obj("photo_keys" to JSONArray(List(n) { "one" })))
        assertEquals(1,photoCount(obj("kind" to "photo")))
        assertEquals(2,photoCount(item("symptom",2)))
        assertEquals(0,photoCount(item("symptom",11)))
        assertEquals(0,photoCount(item("note",1)))
    }
}
