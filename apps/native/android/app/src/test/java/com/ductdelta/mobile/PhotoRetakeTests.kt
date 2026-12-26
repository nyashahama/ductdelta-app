package com.ductdelta.mobile

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class PhotoRetakeTests {
    private val route = Route(Page.IDENTIFY, "job", "", 1)
    private val job =
        obj("id" to "job", "assigned_to" to "tech", "status" to "open", "version" to 1)
    private val site =
        mapOf(
            "site" to "Hall",
            "address" to "1 Main",
            "siteId" to "s",
            "selectedSite" to "Hall",
            "siteVersion" to "2",
            "_jobSite" to "job",
            "mode" to "new",
        )

    private fun preview(work: Workspace, byte: Byte): PhotoReview {
        val scope = PhotoScope(work.epoch, route, PhotoPurpose.Nameplate)
        val review = PhotoReview().begin(scope)
        return review.complete(checkNotNull(review.token), scope, byteArrayOf(byte))
    }

    @Test
    fun completedRetakeKeepsSiteAndDropsTheWholeOldReadEvenOffline() {
        val work = ServiceStub().restore()
        work.store(route.path, job)
        val first = work.commitPhoto(preview(work, 1), route, site).fields
        val file = first.getValue("_plate")
        val edited =
            first +
                mapOf(
                    "serial" to "A corrected",
                    "plate" to "upload-A",
                    "model" to "A",
                    "manufacturer" to "Old",
                    "refrigerant" to "R-12",
                    "voltage" to "120",
                    "modelId" to "id-A",
                    "matched" to "Old|A",
                    "mode" to "existing",
                )
        work.saveDraft(route.draft, Record(edited))
        val next = work.commitPhoto(preview(work, 2), route, edited).fields
        assertEquals(site, next - "_plate")
        val saved = work.drafts.obj(route.draft)
        assertEquals(next, saved.keys().asSequence().associateWith { saved.str(it) })
        assertNull(work.stagedMedia(file))
        assertArrayEquals(byteArrayOf(2), work.stagedMedia(next.getValue("_plate")))
    }

    @Test
    fun firstScanFillsGapsButRetakeAndRemovalCannotReuseTheSerialOrMatch() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        api.put = { _, _ -> }
        api.request = { path, body ->
            if (path == "/uploads") obj("key" to "upload")
            else {
                assertEquals("s", body?.str("site_id"))
                obj(
                    "fields" to
                        obj(
                            "manufacturer" to obj("value" to "Maker"),
                            "model" to obj("value" to "M"),
                            "serial" to obj("value" to "B", "confidence" to 0.7),
                        ),
                    "equipment_model" to obj("id" to "m"),
                    "existing_asset" to
                        obj("id" to "b", "manufacturer_text" to "Maker", "serial" to "B"),
                )
            }
        }
        work.store(route.path, job)
        val first = work.scanPlate(route, site + ("serial" to "A"), preview(work, 1)) { true }
        assertEquals("A", first.fields["serial"])
        assertEquals("m", first.fields["modelId"])
        assertNull(first.match)
        assertNull(plateWarning(first.fields, "serial"))
        val next = work.scanPlate(route, first.fields, preview(work, 2)) { true }
        assertEquals("B", next.fields["serial"])
        assertEquals("b", next.match?.id)
        assertNotNull(plateWarning(next.fields, "serial"))
        val edited = next.fields + ("serial" to "B2")
        assertNull(plateWarning(edited, "serial"))
        val removed = work.removePlate(route, edited)
        assertEquals(site, removed)
        val saved = work.drafts.obj(route.draft)
        assertEquals(site, saved.keys().asSequence().associateWith { saved.str(it) })
        assertNull(work.stagedMedia(next.fields.getValue("_plate")))
        val after = work.scanPlate(route, removed, preview(work, 3)) { true }
        assertEquals("B", after.fields["serial"])
    }

    @Test
    fun cancelledOrStaleReadLeavesDraftAndFileAloneAndRejectedKeyIsNotSaved() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store(route.path, job)
        val original =
            work.commitPhoto(preview(work, 1), route, site).fields +
                mapOf("serial" to "A corrected", "plate" to "upload-A")
        work.saveDraft(route.draft, Record(original))
        api.put = { _, _ -> }
        for (attempt in listOf("cancel", "stale", "rejected")) {
            var current = true
            api.request = { path, _ ->
                when {
                    path == "/uploads" -> obj("key" to "upload-B")
                    attempt == "cancel" -> throw CancellationException()
                    attempt == "rejected" -> throw ServiceError(422, "Invalid photo")
                    else -> {
                        current = false
                        obj("fields" to obj("serial" to obj("value" to "B")))
                    }
                }
            }
            try {
                val next = work.scanPlate(route, original, preview(work, 2)) { current }
                assertEquals("rejected", attempt)
                assertNull(next.fields["plate"])
                assertNull(next.fields["serial"])
                assertArrayEquals(byteArrayOf(2), work.stagedMedia(next.fields.getValue("_plate")))
            } catch (_: CancellationException) {
                assertNotEquals("rejected", attempt)
                val saved = work.drafts.obj(route.draft)
                assertEquals(original, saved.keys().asSequence().associateWith { saved.str(it) })
                assertArrayEquals(byteArrayOf(1), work.stagedMedia(original.getValue("_plate")))
            }
        }
    }

    @Test
    fun readingAgainReusesTheUploadAndRespectsClearedFieldsAndAManualModel() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store(route.path, job)
        var uploads = 0
        api.put = { _, _ -> uploads++ }
        api.request = { path, _ ->
            if (path == "/uploads") obj("key" to "upload")
            else
                obj(
                    "fields" to
                        obj(
                            "manufacturer" to obj("value" to "Maker"),
                            "model" to obj("value" to "M"),
                            "serial" to obj("value" to "B"),
                        ),
                    "equipment_model" to obj("id" to "catalog"),
                )
        }
        val typed = site + mapOf("serial" to "A", "model" to "m")
        val first = work.scanPlate(route, typed, preview(work, 1)) { true }
        assertEquals("catalog", first.fields["modelId"])
        val edited = first.fields + mapOf("serial" to "", "modelId" to "manual")
        val retry = work.scanPlate(route, edited, null) { true }
        assertEquals(1, uploads)
        assertEquals("", retry.fields["serial"])
        assertEquals("manual", retry.fields["modelId"])
        assertEquals(first.fields["_plate"], retry.fields["_plate"])
    }
}
