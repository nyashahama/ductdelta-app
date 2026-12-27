package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class CaptureTests {
    @Test
    fun nameplateSurvivesRelaunchAndTransfersFromDraftToQueue() {
        val service = ServiceStub()
        val route = Route(Page.IDENTIFY, "job", "", 1)
        val work = service.restore()
        val bytes = "label".toByteArray()
        val fields =
            work.stageNameplate(route.draft, mapOf("site" to "Hall", "plate" to "old"), bytes)
        assertEquals("Hall", fields["site"])
        assertNull(fields["plate"])
        val restored = service.restore()
        val row = change("job", "/assets", obj("id" to "a"))
        val file = restored.drafts.obj(route.draft).str("_plate")
        assertTrue(file.isNotBlank())
        assertArrayEquals(bytes, restored.stagedMedia(file))
        restored.enqueue(listOf(row), route.draft)
        assertNull(restored.stagedMedia(file))
        assertFalse(restored.drafts.has(route.draft))
        assertArrayEquals(bytes, restored.capture(row))
        restored.discard("job")
        assertNull(restored.capture(row))
        val next = restored.stageNameplate(route.draft, emptyMap(), bytes)
        restored.saveDraft(route.draft, null)
        assertNull(restored.stagedMedia(next.getValue("_plate")))
    }

    @Test
    fun renewOnlyExpiredNameplateAndPreserveIdentity() = runBlocking {
        val service = ServiceStub()
        val job = uuid7()
        val asset = uuid7()
        val work = service.restore()
        val base = obj("id" to job, "version" to 2, "assigned_to" to "tech", "status" to "open")
        work.store("/jobs/" + job, base)
        val original =
            change(
                    job,
                    "/assets",
                    obj(
                        "id" to asset,
                        "manufacturer_text" to "Blue",
                        "model_text" to "FX",
                        "site_id" to "s",
                        "nameplate_photo_key" to "old",
                    ),
                )
                .put("input", obj("secret" to "local"))
        val bytes = "new capture".toByteArray()
        val link =
            change(job, "/jobs/" + job, obj("asset_id" to asset), "PATCH", 2)
                .put("unit_preview", original.obj("body"))
        work.enqueueWithCapture(listOf(original, link), original.id, bytes, "photo")
        var calls = 0
        service.put = { data, slot ->
            assertArrayEquals(bytes, data)
            assertEquals("new", slot.str("key"))
        }
        service.request = { path, body ->
            if (path == "/uploads") {
                assertEquals("photo", body!!.str("kind"))
                assertEquals(bytes.size, body.int("bytes"))
                obj("key" to "new")
            } else {
                assertEquals("/sync", path)
                calls++
                val sent = body!!.rows("mutations").first()
                assertEquals(listOf(original.id, link.id), body.rows("mutations").map { it.id })
                assertEquals(link.str("if_match"), body.rows("mutations").last().str("if_match"))
                assertEquals(original.id, sent.id)
                assertEquals(original.str("idempotency_key"), sent.str("idempotency_key"))
                assertEquals(
                    if (calls == 1) "old" else "new",
                    sent.obj("body").str("nameplate_photo_key"),
                )
                assertFalse(sent.obj("body").has("payload"))
                listOf("blob", "input", "unit_preview", "status", "error", "capture_issue")
                    .forEach { assertFalse(sent.has(it)) }
                val receipt =
                    if (calls == 1)
                        obj(
                            "id" to original.id,
                            "status" to 404,
                            "problem" to obj("code" to "upload_not_found"),
                        )
                    else
                        obj(
                            "id" to original.id,
                            "status" to 201,
                            "body" to sent.obj("body").put("version", 1),
                        )
                val selection =
                    if (calls == 1) obj("id" to link.id, "status" to 424)
                    else
                        obj(
                            "id" to link.id,
                            "status" to 200,
                            "body" to base.adding(obj("asset_id" to asset, "version" to 3)),
                        )
                obj("results" to JSONArray().put(receipt).put(selection))
            }
        }
        work.sync()
        assertFalse(work.queue.first().obj("body").has("nameplate_photo_key"))
        val restored = service.restore()
        assertNull(restored.capture(original))
        assertArrayEquals(bytes, restored.capture(restored.queue.first()))
        restored.sync()
        assertEquals("Automatic replay must wait for review", 1, calls)
        assertEquals(404, restored.queue.first().int("status"))
        restored.retry(original.id)
        restored.sync()
        assertEquals(2, calls)
        assertTrue(restored.queue.isEmpty())
        assertNull(restored.capture(original))
    }

    @Test
    fun unavailablePhotoBlocksOnlyItsGroup() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val job = uuid7()
        val missing = event("v", "photo", obj()).put("blob", "photo")
        val other = change(job, "/jobs", obj("id" to job, "reported_fault" to "Noise"))
        work.enqueue(listOf(missing, event("v", "note", obj("text" to "same group")), other))
        service.request = { path, body ->
            assertEquals("/sync", path)
            assertEquals(listOf(other.id), body!!.rows("mutations").map { it.id })
            obj(
                "results" to
                    JSONArray()
                        .put(
                            obj(
                                "id" to other.id,
                                "status" to 201,
                                "body" to
                                    other
                                        .obj("body")
                                        .adding(obj("version" to 1, "status" to "open")),
                            )
                        )
            )
        }
        work.sync()
        assertEquals(2, work.queue.size)
        assertTrue(work.queue.first().str("error").contains("unavailable"))
        assertTrue(sendable(work.queue).isEmpty())
    }
}
