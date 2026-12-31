package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class PhotoCommitTests {
    private val job =
        obj(
            "id" to "job",
            "assigned_to" to "tech",
            "status" to "open",
            "version" to 1,
            "asset_id" to "unit",
            "asset" to obj("id" to "unit"),
        )
    private val bytes = byteArrayOf(5, 4, 3, 2, 1)

    private class PhotoStore(val base: MemoryStore) : Storage {
        override fun read(key: String) = base.read(key)

        override fun clear(scope: String) = base.clear(scope)

        var fail = ""

        override fun write(key: String, bytes: ByteArray?) {
            if (bytes != null && fail.isNotEmpty() && fail in key) throw IOException("Storage full")
            base.write(key, bytes)
        }
    }

    @Test
    fun fullJournalDoesNotRemoveTheNameplateOrMoveTheDraft() = runBlocking {
        val api = ServiceStub()
        val sample = UnitConflictTestsData()
        val initial = api.restore()
        initial.store("/jobs/" + sample.job, sample.order)
        val create =
            sample.refused.adding(
                obj("body" to sample.entered.adding(obj("nameplate_photo_key" to "uploaded")))
            )
        initial.enqueueWithCapture(listOf(create, sample.selection), create.id, bytes, "photo")
        initial.saveDraft(sample.source.draft, Record(sample.fields))
        val disk = PhotoStore(api.storage)
        val work = Workspace(api.origin, api, disk).apply { restore() }
        api.request = { path, _ ->
            if (path.startsWith("/jobs/")) sample.order else sample.existing
        }
        val approval = requireNotNull(work.unitReplacement(sample.job)).approval
        disk.fail = "\nwork"
        assertEquals(
            "Storage full",
            runCatching { work.replaceUnit(approval) }.exceptionOrNull()?.message,
        )
        val copy = api.restore()
        assertEquals(copy.queue.map { it.id }, work.queue.map { it.id })
        val verified = requireNotNull(copy.unitReplacement(sample.job))
        assertEquals(sample.fields, verified.fields)
        assertArrayEquals(bytes, copy.reviewPlate(verified.approval))
        assertFalse(copy.drafts.has(sample.target.draft))
    }

    @Test
    fun previewRetriesBothMediaAndJournalWritesBeforeRelease() {
        val api = ServiceStub()
        api.restore().store("/jobs/job", job)
        val disk = PhotoStore(api.storage)
        val work = Workspace(api.origin, api, disk).apply { restore() }
        val route = Route(Page.START, "job", "unit", 1)
        val fields = mapOf("symptom" to "Buzzing")
        work.saveDraft(route.draft, Record(fields))
        val scope = PhotoScope(work.epoch, route, PhotoPurpose.Issue)
        val picking = PhotoReview().begin(scope)
        val review = picking.complete(checkNotNull(picking.token), scope, bytes)
        for (key in listOf("\nstaged\n", "\nwork")) {
            disk.fail = key
            assertTrue(runCatching { work.commitPhoto(review, route, fields) }.isFailure)
            assertArrayEquals(bytes, review.preview)
            assertEquals(fields, work.issueFields(route))
            assertTrue(work.queue.isEmpty())
            assertFalse(api.storage.records.keys.any { "\nstaged\n" in it })
        }
        disk.fail = ""
        work.commitPhoto(review, route, fields)
        val again = api.restore()
        val saved = again.issueFields(route)
        assertEquals(listOf("issuePhoto0"), issuePhotos(saved))
        assertArrayEquals(bytes, again.stagedMedia(saved["_issuePhoto0"].orEmpty()))
    }

    @Test
    fun photoWithoutExplicitCaptionNeverConsumesTheDraftNote() {
        for (text in listOf("For the lead", "🔧".repeat(501))) {
            val api = ServiceStub()
            val work = api.restore()
            val visit =
                obj("id" to "v", "job_id" to "job", "status" to "active", "events" to JSONArray())
            work.store("/jobs/job", job.adding(obj("status" to "in_progress", "session" to visit)))
            work.store("/sessions/v", visit)
            val route = Route(Page.VISIT, "v", "job")
            val tools = VisitTools(route.id, route.context, "unit", work.epoch)
            val source = requireNotNull(visitCapture(tools, visit))
            val scope = PhotoScope(work.epoch, route, PhotoPurpose.Visit(source))
            val picking = PhotoReview().begin(scope)
            val review = picking.complete(checkNotNull(picking.token), scope, bytes)
            val fields = mapOf("note" to text, "answer-1" to "Unsent answer")
            work.saveDraft(route.draft, Record(fields))
            val row = requireNotNull(work.commitPhoto(review, route, fields).row)
            assertFalse(row.obj("body").obj("payload").has("caption"))
            val stored = api.restore()
            assertEquals(text, stored.drafts.obj(route.draft).str("note"))
            assertEquals("Unsent answer", stored.drafts.obj(route.draft).str("answer-1"))
            assertEquals(listOf(row.id), stored.queue.map { it.id })
        }
    }

    @Test
    fun visitPhotoRechecksTheSavedAssignmentAndPreservesTheNoteUntilCommit() {
        val api = ServiceStub()
        val visit =
            obj("id" to "v", "job_id" to "job", "status" to "active", "events" to JSONArray())
        val active = job.adding(obj("status" to "in_progress", "session" to visit))
        val start = api.restore()
        start.store("/jobs/job", active)
        start.store("/sessions/v", visit)
        val disk = PhotoStore(api.storage)
        val work = Workspace(api.origin, api, disk).apply { restore() }
        val route = Route(Page.VISIT, "v", "job")
        val fields = mapOf("note" to "Fan stopped", "reason" to "My reason")
        work.saveDraft(route.draft, Record(fields))
        val tools = VisitTools(route.id, route.context, "unit", work.epoch)
        val source = requireNotNull(visitCapture(tools, visit))
        val scope = PhotoScope(work.epoch, route, PhotoPurpose.Visit(source))
        val picking = PhotoReview().begin(scope)
        val review = picking.complete(checkNotNull(picking.token), scope, bytes)
        for (key in listOf("\nfiles\n", "\nwork")) {
            disk.fail = key
            assertTrue(runCatching { work.commitPhoto(review, route, fields) }.isFailure)
            assertTrue(work.queue.isEmpty())
            assertEquals("Fan stopped", work.drafts.obj(route.draft).str("note"))
            assertFalse(api.storage.records.keys.any { "\nfiles\n" in it })
        }
        disk.fail = ""
        work.store("/jobs/job", active.adding(obj("assigned_to" to "other", "version" to 2)))
        assertTrue(runCatching { work.commitPhoto(review, route, fields) }.isFailure)
        assertTrue(work.queue.isEmpty())
        work.store("/jobs/job", active.adding(obj("version" to 3)))
        val oversized = "🔧".repeat(501)
        assertTrue(validVisitCaption("🔧".repeat(500)))
        assertFalse(validVisitCaption(oversized))
        assertTrue(
            runCatching { work.commitPhoto(review, route, mapOf("note" to oversized), oversized) }
                .isFailure
        )
        assertTrue(
            runCatching { work.commitPhoto(review, route, fields, "Earlier note") }.isFailure
        )
        assertTrue(work.queue.isEmpty())
        val row = requireNotNull(work.commitPhoto(review, route, fields, fields["note"]).row)
        assertTrue(work.drafts.obj(route.draft).str("note").isEmpty())
        assertEquals("Fan stopped", row.obj("body").obj("payload").str("caption"))
        assertEquals(listOf(row.id), work.queue.map { it.id })
        assertArrayEquals(bytes, work.capture(row))
        assertEquals("My reason", work.drafts.obj(route.draft).str("reason"))
    }
}
