package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class CaptureTests {
    @Test fun renewOnlyExpiredNameplateAndPreserveIdentity() = runBlocking {
        val service = ServiceStub()
        val job = uuid7()
        val asset = uuid7()
        val work = service.restore()
        val original = change(job,"/assets",obj("id" to asset,"model_text" to "FX","site_id" to "s","nameplate_photo_key" to "old"))
            .put("unit_preview",obj("id" to asset)).put("input",obj("secret" to "local"))
        val bytes = "new capture".toByteArray()
        work.enqueueWithCapture(listOf(original),original.id,bytes,"photo")
        var calls = 0
        service.put = { data,slot -> assertArrayEquals(bytes,data); assertEquals("new",slot.str("key")) }
        service.request = { path,body ->
            if (path == "/uploads") {
                assertEquals("photo",body!!.str("kind"))
                assertEquals(bytes.size,body.int("bytes"))
                obj("key" to "new")
            } else {
                assertEquals("/sync",path)
                calls++
                val sent = body!!.rows("mutations").single()
                assertEquals(original.id,sent.id)
                assertEquals(original.str("idempotency_key"),sent.str("idempotency_key"))
                assertEquals(if(calls == 1) "old" else "new",sent.obj("body").str("nameplate_photo_key"))
                assertFalse(sent.obj("body").has("payload"))
                listOf("blob","input","unit_preview","status","error").forEach { assertFalse(sent.has(it)) }
                val receipt = if (calls == 1) obj("id" to original.id,"status" to 404,"problem" to obj("code" to "upload_not_found"))
                    else obj("id" to original.id,"status" to 201,"body" to sent.obj("body").put("version",1))
                obj("results" to JSONArray().put(receipt))
            }
        }
        work.sync()
        assertFalse(work.queue.single().obj("body").has("nameplate_photo_key"))
        val restored = service.restore()
        assertArrayEquals(bytes,restored.capture(original))
        restored.sync()
        assertEquals(2,calls)
        assertTrue(restored.queue.isEmpty())
        assertNull(restored.capture(original))
    }

    @Test fun unavailablePhotoBlocksOnlyItsGroup() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val job = uuid7()
        val missing = event("v","photo",obj()).put("blob","photo")
        val other = change(job,"/jobs",obj("id" to job,"reported_fault" to "Noise"))
        work.enqueue(listOf(missing,event("v","note",obj("text" to "same group")),other))
        service.request = { path,body ->
            assertEquals("/sync",path)
            assertEquals(listOf(other.id),body!!.rows("mutations").map { it.id })
            obj("results" to JSONArray().put(obj("id" to other.id,"status" to 201,
                "body" to other.obj("body").adding(obj("version" to 1,"status" to "open")))))
        }
        work.sync()
        assertEquals(2,work.queue.size)
        assertTrue(work.queue.first().str("error").contains("unavailable"))
        assertTrue(sendable(work.queue).isEmpty())
    }
}
