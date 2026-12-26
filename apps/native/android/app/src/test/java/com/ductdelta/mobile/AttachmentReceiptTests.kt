package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AttachmentReceiptTests {
    @Test
    fun observationRequiresTheSubmittedPayload() {
        // Earlier Expo observations omit client_created_at and standalone photos omit the caption
        // and card.
        fun accepted(kind: String, submitted: Record, returned: Record?): Boolean {
            val body = obj("id" to "observation", "kind" to kind, "payload" to submitted)
            val row = change("visit", "/sessions/visit/events", body)
            val received = body.adding(obj("actor" to "tech", "seq" to 5)).put("payload", returned)
            return validReceipt(
                row,
                obj(
                    "session" to obj("id" to "visit", "status" to "active", "job_id" to "job"),
                    "event" to received,
                ),
            )
        }
        val note = obj("v" to 1, "text" to "Fan off")
        val photo = obj("v" to 1, "key" to "panel")
        val audio = obj("v" to 1, "key" to "clip", "duration_ms" to 2300, "for_card_seq" to 2)
        for ((kind, body) in listOf("note" to note, "photo" to photo, "audio" to audio)) {
            assertTrue(accepted(kind, body, body))
            assertFalse(accepted(kind, body, null))
            assertFalse(accepted(kind, body, body.adding(obj("v" to 2))))
            assertFalse(accepted(kind, obj("v" to 1), obj("v" to 1)))
        }
        assertFalse(accepted("note", note, note.adding(obj("text" to "Fan on"))))
        assertFalse(accepted("photo", photo, photo.adding(obj("key" to "other"))))
        assertFalse(accepted("photo", photo.adding(obj("caption" to "Panel")), photo))
        assertFalse(accepted("photo", photo, photo.adding(obj("for_card_seq" to "2"))))
        val local = photo.adding(obj("key" to "local://pending"))
        assertFalse(accepted("photo", local, local))
        assertFalse(accepted("audio", audio, audio.adding(obj("key" to "other"))))
        assertFalse(accepted("audio", audio, audio.adding(obj("duration_ms" to 2301))))
        assertFalse(accepted("audio", audio, audio.adding(obj("duration_ms" to "2300"))))
        assertFalse(accepted("audio", audio, audio.adding(obj("for_card_seq" to 3))))
    }

    @Test
    fun nameplateReceiptMustConfirmTheUpload() {
        val asset = obj("id" to "asset", "site_id" to "site", "model_text" to "FX")
        val withPhoto = asset.adding(obj("nameplate_photo_key" to "plate"))
        val row = change("job", "/assets", withPhoto)
        assertFalse(validReceipt(row, asset.adding(obj("version" to 1))))
        assertFalse(
            validReceipt(row, asset.adding(obj("version" to 1, "nameplate_photo_key" to "other")))
        )
        assertTrue(validReceipt(row, withPhoto.adding(obj("version" to 1))))
        assertTrue(
            validReceipt(
                change("job", "/assets", asset),
                asset.adding(obj("version" to 1, "nameplate_photo_key" to JSONObject.NULL)),
            )
        )
    }

    @Test
    fun onlyConfirmedCapturesAreReleasedAndRetryReusesUpload() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val files = profileScope(work.origin, work.profile) + "\nfiles\n"
        val photo = event("v", "photo", obj("caption" to "Panel"))
        val audio = event("v", "audio", obj("duration_ms" to 2400))
        for (row in listOf(photo, audio)) {
            val kind = row.obj("body").str("kind")
            work.enqueueWithCapture(listOf(row), row.id, kind.toByteArray(), kind)
        }
        var uploads = 0
        var attempts = 0
        service.put = { _, _ -> uploads++ }
        service.request = { path, body ->
            if (path == "/uploads") obj("key" to "stored-" + body!!.str("kind"))
            else {
                assertEquals("/sync", path)
                attempts++
                val sent = body!!.rows("mutations")
                assertEquals(
                    if (attempts == 1) listOf(photo.id, audio.id) else listOf(photo.id),
                    sent.map { it.id },
                )
                val results =
                    sent.map { row ->
                        val isPhoto = row.id == photo.id
                        assertEquals(
                            if (isPhoto) "stored-photo" else "stored-audio",
                            captureKey(row),
                        )
                        val event =
                            row.obj("body")
                                .adding(obj("seq" to (if (isPhoto) 2 else 3), "actor" to "tech"))
                        if (isPhoto && attempts == 1) event.obj("payload").put("key", "other")
                        val receipt =
                            obj(
                                "session" to
                                    obj("id" to "v", "job_id" to "j", "status" to "active"),
                                "event" to event,
                            )
                        obj("id" to row.id, "status" to 201, "body" to receipt)
                    }
                obj("results" to JSONArray(results))
            }
        }
        work.sync()
        val restored = service.restore()
        assertEquals(listOf(photo.id), restored.queue.map { it.id })
        assertArrayEquals("photo".toByteArray(), restored.capture(photo))
        assertNull(service.storage.read(files + audio.id))
        assertEquals(
            listOf(audio.obj("body").id),
            restored.cached("/sessions/v").rows("events").map { it.id },
        )
        restored.sync()
        assertEquals(2, uploads)
        assertEquals(2, attempts)
        assertTrue(restored.queue.isEmpty())
        assertNull(service.storage.read(files + photo.id))
        assertEquals(
            listOf(photo.obj("body").id, audio.obj("body").id),
            restored.cached("/sessions/v").rows("events").map { it.id },
        )
    }
}
