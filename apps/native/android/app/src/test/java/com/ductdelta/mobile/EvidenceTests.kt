package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import java.io.IOException

class EvidenceTests {
    private val photo = "/v1/sessions/visit/events/symptom/photos/1"
    private val second = "/v1/sessions/visit/events/symptom/photos/2"
    @Test fun eachPhotoIsScopedToItsVisitAndRefusalClearsTheCopy() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        var downloads = 0
        service.fetch = { _,_ -> downloads++; byteArrayOf(-1,-40,-1,downloads.toByte(),-1,-39) }
        w.store("/sessions/visit",obj("id" to "visit","job_id" to "job"))
        val one = w.image("symptom",photo)
        val two = w.image("symptom",second)
        assertFalse(one.contentEquals(two))
        assertArrayEquals(one,w.image("symptom",photo))
        assertFalse(one.contentEquals(w.image("symptom",photo,false)))
        assertEquals(3,downloads)
        service.request = { _,_ -> throw ServiceError(403,"No access") }
        try { w.get("/sessions/visit"); fail() } catch (_:ServiceError) {}
        val reopened = service.restore()
        service.fetch = { _,_ -> throw IOException() }
        try { reopened.image("symptom",photo); fail("A refused photo was returned") } catch (_:IOException) {}
        assertFalse(service.storage.records.values.any { it.contentEquals(one) || it.contentEquals(two) })
    }
    @Test fun signedURLNeverCarriesBearerAndOnlyInternalRefusalsExpireLogin() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        service.fetch = { _,token -> assertTrue(token.isEmpty()); throw ServiceError(401,"Expired object URL") }
        try { w.image("p","https://images.example.test/p",false); fail() } catch (_:ServiceError) {}
        assertTrue(w.signedIn)
        service.fetch = { _,token -> assertEquals("test",token); throw ServiceError(401,"Sign in again") }
        try { w.image("symptom", photo); fail() } catch (_:ServiceError) {}
        assertFalse(w.signedIn)
    }
    @Test fun evidenceCountLimits() {
        fun item(kind:String,n:Int) = obj("kind" to kind,"payload" to obj("photo_keys" to JSONArray(List(n) { "one" })))
        assertEquals(1,photoCount(obj("kind" to "photo")))
        assertEquals(2,photoCount(item("symptom",2)))
        assertEquals(0,photoCount(item("symptom",11)))
        assertEquals(0,photoCount(item("note",1)))
    }
}
