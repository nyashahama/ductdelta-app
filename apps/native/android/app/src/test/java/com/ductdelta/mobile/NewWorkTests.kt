package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class NewWorkTests {
    @Test
    fun keepDraftRetryAndSiteSearchSeparateFromJobCreation() {
        assertEquals(
            NewWorkAction.RETRY,
            newWorkAction(offline = true, choosing = true, saveFailed = true),
        )
        assertEquals(
            NewWorkAction.RETRY,
            newWorkAction(offline = false, choosing = false, saveFailed = true),
        )
        assertEquals(
            NewWorkAction.SEARCH,
            newWorkAction(offline = false, choosing = true, saveFailed = false),
        )
        assertEquals(
            NewWorkAction.OFFLINE,
            newWorkAction(offline = true, choosing = false, saveFailed = false),
        )
        assertEquals(
            NewWorkAction.CREATE,
            newWorkAction(offline = false, choosing = false, saveFailed = false),
        )
    }

    private val form = Route(Page.NEW).draft
    private val site = uuid7()
    private val job = uuid7()
    private val destination = Route(Page.IDENTIFY, job, "", 1).draft
    private val fields =
        mapOf(
            "site" to "North",
            "address" to "1 Road",
            "siteId" to site,
            "selectedSite" to "North",
            "siteVersion" to "2",
            "fault" to "  Fan stopped  ",
        )

    @Test
    fun reportsToggleWholeLinesAndKeepTypingWithinLimit() {
        val words = "No cooling after lunch  "
        val one = toggledReport(words, "No cooling")
        assertEquals("$words\nNo cooling", one)
        assertEquals("$words\nNo heat", toggledReport(toggledReport(one, "No heat"), "No cooling"))
        assertThrows(ServiceError::class.java) { toggledReport("a".repeat(2000), "No heat") }
    }

    @Test
    fun offlineJobHandsOffOnlySiteAndClearsOnlyItsOwnDraft() {
        val api = ServiceStub()
        val work = api.restore()
        work.saveDraft("other", obj("text" to "keep"))
        work.saveDraft(form, Record(fields))
        work.queueNewJob(fields, job)
        val reopened = api.restore()
        val row = reopened.queue.single()
        assertEquals(job, row.str("resource_id"))
        assertEquals("Fan stopped", row.obj("body").str("reported_fault"))
        assertEquals(setOf("id", "reported_fault"), row.obj("body").keys().asSequence().toSet())
        assertFalse(wireMutation(row).has("site_preview"))
        assertFalse(reopened.drafts.has(form))
        assertFalse(reopened.drafts.obj(destination).has("fault"))
        assertEquals(site, reopened.drafts.obj(destination).str("siteId"))
        val preview = reopened.withJobSite(jobView(obj("id" to job), reopened.queue))
        assertEquals("North", preview.obj("asset").str("site_name"))
        assertTrue(preview.obj("asset").id.isEmpty())
        assertThrows(ServiceError::class.java) { reopened.queueNewJob(fields, job) }
        assertEquals(0, api.restore("other").drafts.length())
        reopened.discard(job)
        assertFalse(reopened.drafts.has(destination))
        assertEquals("keep", reopened.drafts.obj("other").str("text"))
    }

    @Test
    fun optionalIssueAndInvalidEntries() {
        val work = ServiceStub().restore()
        for (invalid in
            listOf(
                mapOf("fault" to "a".repeat(2001)),
                mapOf("address" to "2 Road"),
                mapOf("site" to "South", "siteId" to site, "selectedSite" to "North"),
            )) {
            assertThrows(ServiceError::class.java) { work.queueNewJob(invalid, job) }
        }
        assertTrue(work.queue.isEmpty())
        work.queueNewJob(mapOf("fault" to " \n "), job)
        assertEquals(1, work.queue.single().obj("body").length())
        assertFalse(work.drafts.has(destination))
    }

    @Test
    fun restartRechecksDraftAccountAndLatestSite() {
        val work = ServiceStub().restore()
        work.saveDraft(form, Record(fields))
        val changed = fields + ("fault" to "Rattle")
        work.saveDraft(form, Record(changed))
        assertEquals(changed, work.restartNewWork(fields, work.epoch))
        assertThrows(ServiceError::class.java) { work.restartNewWork(changed, work.epoch + 1) }
        work.store("/sites/$site", obj("id" to site, "version" to 3, "name" to "Annex"))
        val latest = requireNotNull(work.restartNewWork(changed, work.epoch))
        assertEquals("Annex", latest["site"])
        assertEquals("", latest["address"])
        assertEquals("Annex", latest["selectedSite"])
        assertTrue(work.drafts.has(form))
        assertNull(work.restartNewWork(latest, work.epoch))
        assertFalse(work.drafts.has(form))
    }

    @Test
    fun siteStaysUntilConfirmedCancellation() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.queueNewJob(mapOf("site" to "Depot"), job)
        val open = obj("id" to job, "status" to "open", "assigned_to" to "tech", "version" to 1)
        var receipt = open
        api.request = { _, body ->
            obj(
                "results" to
                    JSONArray()
                        .put(
                            obj(
                                "id" to body?.rows("mutations")?.single()?.id,
                                "status" to 200,
                                "body" to receipt,
                            )
                        )
            )
        }
        work.sync()
        assertEquals("Depot", work.withJobSite(open).obj("asset").str("site_name"))
        assertEquals(
            0,
            work.withJobSite(open.adding(obj("assigned_to" to "other"))).obj("asset").length(),
        )
        assertEquals(
            0,
            work.withJobSite(open.adding(obj("asset_id" to "unit"))).obj("asset").length(),
        )
        work.enqueue(listOf(change(job, "/jobs/$job/cancel", obj(), version = 1)))
        assertTrue(work.drafts.has(destination))
        receipt = open.adding(obj("status" to "cancelled", "version" to 2))
        work.sync()
        assertFalse(work.drafts.has(destination))
    }

    @Test
    fun writeFailureLeavesDraftAndQueueTogetherForRetry() {
        val api = ServiceStub()
        val initial = api.restore()
        initial.saveDraft(form, Record(fields))
        val storage =
            object : Storage {
                var full = true

                override fun read(key: String) = api.storage.read(key)

                override fun clear(scope: String) = api.storage.clear(scope)

                override fun write(key: String, bytes: ByteArray?) {
                    if (full && key.endsWith("\nwork")) throw ServiceError(0, "Storage full")
                    api.storage.write(key, bytes)
                }
            }
        val work = Workspace(api.origin, api, storage)
        work.restore()
        val key = work.newWorkID
        assertThrows(ServiceError::class.java) { work.queueNewJob(fields, key) }
        assertEquals(fields, work.savedNewWork)
        assertTrue(work.queue.isEmpty())
        val again = api.restore()
        assertEquals(key, again.newWorkID)
        assertFalse(again.drafts.has(Route(Page.IDENTIFY, key, "", 1).draft))
        storage.full = false
        work.queueNewJob(fields, key)
        assertEquals(key, work.queue.single().obj("body").id)
        assertFalse(work.drafts.has(form))
    }

    @Test
    fun transientSearchAndRecreatedDraftWithSameWords() {
        val work = ServiceStub().restore()
        work.saveDraft(form, obj("siteQuery" to "West", "siteMode" to "find"))
        assertFalse(work.drafts.has(form))
        work.saveDraft(form, obj("siteQuery" to "West", "fault" to "Buzzing"))
        assertFalse(work.drafts.obj(form).has("siteQuery"))
        val previous = work.newWorkID
        work.saveDraft(form, null)
        val same = mapOf("fault" to "Buzzing")
        work.saveDraft(form, Record(same))
        assertNotEquals(previous, work.newWorkID)
        assertEquals(same, work.restartNewWork(same, work.epoch, previous))
        assertEquals(same, work.savedNewWork)
    }

    @Test
    fun assignmentKeepsSiteUntilMatchingReceipt() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.queueNewJob(fields, job)
        val patch =
            change(job, "/jobs/$job", obj("asset_id" to "unit"), method = "PATCH", version = 1)
        work.enqueue(listOf(patch), destination)
        assertTrue(jobSiteOnly(work.drafts.obj(destination), job))
        val open = obj("id" to job, "version" to 1, "status" to "open", "assigned_to" to "tech")
        api.request = { _, body ->
            val receipts =
                body!!.rows("mutations").map { row ->
                    val result =
                        if (row.id == patch.id)
                            open.adding(obj("asset_id" to "unit", "version" to 2))
                        else open
                    obj("id" to row.id, "status" to 200, "body" to result)
                }
            obj("results" to JSONArray(receipts))
        }
        work.sync()
        assertTrue(work.queue.isEmpty())
        assertFalse(work.drafts.has(destination))
    }
}
