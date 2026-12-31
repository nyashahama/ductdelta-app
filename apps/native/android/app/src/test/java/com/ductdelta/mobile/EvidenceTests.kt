package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class EvidenceTests {
    private val photo = "/v1/sessions/visit/events/symptom/photos/1"
    private val second = "/v1/sessions/visit/events/symptom/photos/2"

    @Test
    fun dispatchingTheSamePhotoButtonTwiceStaysOnTheAdjacentPhoto() {
        val entries = listOf(PhotoEntry("a", photo, ""), PhotoEntry("b", second, ""))
        val first = PhotoGallery(MediaStrings.issue, entries, 0)
        val last = first.moveFrom(first, 1)
        assertEquals("Issue photo 2 of 2", last.label)
        assertSame(entries, last.entries)
        assertSame(last, last.moveFrom(first, 1))
        assertSame(last, last.moveFrom(last, 1))
        val back = last.moveFrom(last, -1)
        assertEquals(first, back)
        assertSame(back, back.moveFrom(first, 1))
        assertSame(back, back.moveFrom(last, -1))
        assertSame(back, back.moveFrom(back, -1))
    }

    @Test
    fun aQueuedTapCannotSkipAPhotoOrMoveAReopenedGallery() {
        val entries = List(3) { PhotoEntry("event$it", "/photo/$it", "") }
        val first = PhotoGallery(MediaStrings.visit, entries, 0)
        assertSame(first, first.moveFrom(first, 2))
        val middle = first.moveFrom(first, 1)
        assertEquals(entries[1], middle.entries[middle.index])
        assertSame(middle, middle.moveFrom(first, 1))
        assertSame(first, first.moveFrom(first.copy(), 1))
        val last = middle.moveFrom(middle, 1)
        assertEquals(entries[2], last.entries[last.index])
        assertEquals(middle, last.moveFrom(last, -1))
    }

    @Test
    fun previewsRequireAccessOnEveryOpenAndAreNeverSaved() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        var downloads = 0
        service.fetch = { _, _ ->
            downloads++
            byteArrayOf(-1, -40, -1, downloads.toByte(), -1, -39)
        }
        w.store("/sessions/visit", obj("id" to "visit", "job_id" to "job"))
        val one = w.image(photo)
        val two = w.image(second)
        assertFalse(one.contentEquals(two))
        assertFalse(one.contentEquals(w.image(photo)))
        assertFalse(
            service.storage.records.values.any { it.contentEquals(one) || it.contentEquals(two) }
        )
        assertFalse(one.contentEquals(w.image(photo)))
        assertEquals(4, downloads)
        service.request = { _, _ -> throw ServiceError(403, "No access") }
        try {
            w.get("/sessions/visit")
            fail()
        } catch (_: ServiceError) {}
        val reopened = service.restore()
        service.fetch = { _, _ -> throw IOException() }
        try {
            reopened.image(photo)
            fail("A refused photo was returned")
        } catch (_: IOException) {}
        assertFalse(
            service.storage.records.values.any { it.contentEquals(one) || it.contentEquals(two) }
        )
    }

    @Test
    fun signedURLNeverCarriesBearerAndOnlyInternalRefusalsExpireLogin() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        service.fetch = { _, token ->
            assertTrue(token.isEmpty())
            throw ServiceError(401, "Expired object URL")
        }
        try {
            w.image("https://images.example.test/p")
            fail()
        } catch (_: ServiceError) {}
        assertTrue(w.signedIn)
        service.fetch = { _, token ->
            assertEquals("test", token)
            throw ServiceError(401, "Sign in again")
        }
        try {
            w.image(photo)
            fail()
        } catch (_: ServiceError) {}
        assertFalse(w.signedIn)
    }

    @Test
    fun replyDelayKeepsPreviewsInMemoryOnly() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        var calls = 0
        service.fetch = { _, _ ->
            if (++calls == 1) throw ServiceError(429, "Wait", 1)
            byteArrayOf(1, 2)
        }
        val data = w.image("/v1/assets/v/nameplate")
        assertEquals(2, calls)
        assertFalse(service.storage.records.values.any { it.contentEquals(data) })
    }

    @Test
    fun galleryFreezesVisitOrderAndKeepsStepAndIssuePhotosSeparate() {
        val issue =
            obj(
                "id" to "symptom",
                "kind" to "symptom",
                "seq" to 1,
                "payload" to obj("photo_keys" to JSONArray(listOf("f1", "f2"))),
            )
        val a = obj("id" to "a", "kind" to "photo", "seq" to 2)
        val b =
            obj("id" to "b", "kind" to "photo", "seq" to 4, "payload" to obj("for_card_seq" to 3))
        val c = obj("id" to "c", "kind" to "photo", "seq" to 5, "pending" to true)
        val pending =
            listOf(obj("id" to "change", "resource_id" to "visit", "body" to c, "blob" to "photo"))
        val events = listOf(issue, b, c, a)
        val photos = requireNotNull(photoGallery("visit", events, c, 1, pending))
        assertEquals(listOf("a", "c"), photos.entries.map { it.event })
        assertEquals("change", photos.entries.last().change)
        assertEquals("Visit photo 2 of 2", photos.label)
        assertEquals("Step photo", photoGallery("visit", events, b, 1, pending)?.label)
        val fault = requireNotNull(photoGallery("visit", events, issue, 2, pending))
        assertEquals(listOf(photo, second), fault.entries.map { it.address })
        assertEquals("Issue photo 2 of 2", fault.label)
        assertNull(photoGallery("other", events, c, 1, pending))
        assertNull(photoGallery("visit", events, issue, 3, pending))
        assertNull(photoGallery("../bad", events, a, 1, pending))
    }

    @Test
    fun evidenceCountLimits() {
        fun item(kind: String, n: Int) =
            obj("kind" to kind, "payload" to obj("photo_keys" to JSONArray(List(n) { "one" })))
        assertEquals(1, photoCount(obj("kind" to "photo")))
        assertEquals(2, photoCount(item("symptom", 2)))
        assertEquals(0, photoCount(item("symptom", 11)))
        assertEquals(0, photoCount(item("note", 1)))
    }
}
