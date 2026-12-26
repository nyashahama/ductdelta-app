package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class NewWorkTests {
    private val form = Route(Page.NEW).draft
    private val site = uuid7()
    private val job = uuid7()
    private val destination = Route(Page.IDENTIFY,job,"",1).draft
    private val fields = mapOf("site" to "North","address" to "1 Road","siteId" to site,
        "selectedSite" to "North","siteVersion" to "2","fault" to "  Fan stopped  ")

    @Test fun reportsToggleWholeLinesAndKeepTypingWithinLimit() {
        val words = "No cooling after lunch  "
        val one = toggledReport(words,"No cooling")
        assertEquals("$words\nNo cooling",one)
        assertEquals("$words\nNo heat",toggledReport(toggledReport(one,"No heat"),"No cooling"))
        assertThrows(ServiceError::class.java) { toggledReport("a".repeat(2000),"No heat") }
    }

    @Test fun offlineJobHandsOffOnlySiteAndClearsOnlyItsOwnDraft() {
        val api = ServiceStub()
        val work = api.restore()
        work.saveDraft("other",obj("text" to "keep"))
        work.saveDraft(form,Record(fields))
        work.queueNewJob(fields,job)
        val reopened = api.restore()
        val row = reopened.queue.single()
        assertEquals(job,row.str("resource_id"))
        assertEquals("Fan stopped",row.obj("body").str("reported_fault"))
        assertEquals(setOf("id","reported_fault"),row.obj("body").keys().asSequence().toSet())
        assertFalse(wireMutation(row).has("site_preview"))
        assertFalse(reopened.drafts.has(form))
        assertFalse(reopened.drafts.obj(destination).has("fault"))
        assertEquals(site,reopened.drafts.obj(destination).str("siteId"))
        val preview = reopened.withJobSite(jobView(obj("id" to job),reopened.queue))
        assertEquals("North",preview.obj("asset").str("site_name"))
        assertTrue(preview.obj("asset").id.isEmpty())
        assertThrows(ServiceError::class.java) { reopened.queueNewJob(fields,job) }
        assertEquals(0,api.restore("other").drafts.length())
        reopened.discard(job)
        assertFalse(reopened.drafts.has(destination))
        assertEquals("keep",reopened.drafts.obj("other").str("text"))
    }

    @Test fun optionalIssueAndInvalidEntries() {
        val work = ServiceStub().restore()
        for (invalid in listOf(mapOf("fault" to "a".repeat(2001)),mapOf("address" to "2 Road"),
            mapOf("site" to "South","siteId" to site,"selectedSite" to "North"))) {
            assertThrows(ServiceError::class.java) { work.queueNewJob(invalid,job) }
        }
        assertTrue(work.queue.isEmpty())
        work.queueNewJob(mapOf("fault" to " \n "),job)
        assertEquals(1,work.queue.single().obj("body").length())
        assertFalse(work.drafts.has(destination))
    }

    @Test fun restartRechecksDraftAccountAndLatestSite() {
        val work = ServiceStub().restore()
        work.saveDraft(form,Record(fields))
        val changed = fields + ("fault" to "Rattle")
        work.saveDraft(form,Record(changed))
        assertEquals(changed,work.restartNewWork(fields,work.epoch))
        assertThrows(ServiceError::class.java) { work.restartNewWork(changed,work.epoch + 1) }
        work.store("/sites/$site",obj("id" to site,"version" to 3,"name" to "Annex"))
        val latest = requireNotNull(work.restartNewWork(changed,work.epoch))
        assertEquals("Annex",latest["site"])
        assertEquals("",latest["address"])
        assertEquals("Annex",latest["selectedSite"])
        assertTrue(work.drafts.has(form))
        assertNull(work.restartNewWork(latest,work.epoch))
        assertFalse(work.drafts.has(form))
    }

    @Test fun siteStaysUntilConfirmedCancellation() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.queueNewJob(mapOf("site" to "Depot"),job)
        val open = obj("id" to job,"status" to "open","assigned_to" to "tech","version" to 1)
        var receipt = open
        api.request = { _,body ->
            obj("results" to JSONArray().put(obj("id" to body?.rows("mutations")?.single()?.id,"status" to 200,"body" to receipt)))
        }
        work.sync()
        assertEquals("Depot",work.withJobSite(open).obj("asset").str("site_name"))
        assertEquals(0,work.withJobSite(open.adding(obj("assigned_to" to "other"))).obj("asset").length())
        assertEquals(0,work.withJobSite(open.adding(obj("asset_id" to "unit"))).obj("asset").length())
        work.enqueue(listOf(change(job,"/jobs/$job/cancel",obj(),version = 1)))
        assertTrue(work.drafts.has(destination))
        receipt = open.adding(obj("status" to "cancelled","version" to 2))
        work.sync()
        assertFalse(work.drafts.has(destination))
    }
}
