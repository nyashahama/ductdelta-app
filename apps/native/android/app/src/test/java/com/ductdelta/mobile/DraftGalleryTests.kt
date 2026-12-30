package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class DraftGalleryTests {
    private val route = Route(Page.START, "job", "unit", 1)
    private val job =
        obj(
            "id" to "job",
            "version" to 1,
            "status" to "open",
            "assigned_to" to "tech",
            "asset_id" to "unit",
            "asset" to obj("id" to "unit"),
        )

    @Test
    fun keepTheSelectedPhotoAndRecheckLocalAccessOnEachOpen() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store(route.path, job)
        var fields = mapOf("symptom" to "Ice on line")
        for (value in 1..3) fields =
            work.stageIssuePhoto(route, fields, byteArrayOf(value.toByte()))
        val file = fields.getValue("_issuePhoto2")
        val gallery = requireNotNull(work.draftGallery(route, file))
        assertEquals("Issue photo 3 of 3", gallery.label)
        assertEquals("Issue photo 3\u00a0of\u00a03", gallery.caption)
        assertEquals(3, gallery.entries.map { it.key }.toSet().size)
        assertTrue(gallery.entries.all { it.address.isEmpty() })
        gallery.entries.forEachIndexed { index, entry ->
            assertArrayEquals(byteArrayOf((index + 1).toByte()), work.draftImage(entry))
        }
        assertNull(work.draftGallery(route, uuid7()))
        assertNull(work.draftGallery(Route(Page.START, "different", "unit", 1), file))
        fields = removingPhoto(fields, "issuePhoto1")
        work.saveDraft(route.draft, Record(fields))
        assertThrows(ServiceError::class.java) { work.draftImage(gallery.entries[1]) }
        assertThrows(ServiceError::class.java) { work.draftImage(gallery.entries[2]) }
        val updated = requireNotNull(work.draftGallery(route, file))
        assertEquals("Issue photo 2 of 2", updated.label)
        assertArrayEquals(byteArrayOf(3), work.draftImage(updated.entries[1]))
        work.store(route.path, job.adding(obj("assigned_to" to "other", "version" to 2)))
        assertThrows(ServiceError::class.java) { work.draftImage(updated.entries[0]) }
        assertTrue(work.queue.isEmpty())
    }
}
