package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class EndDraftTests {
    val visit = obj("id" to "visit", "job_id" to "job", "status" to "active")
    val reading = Route(Page.READING, "visit", "job", 2).draft
    val newer = Route(Page.READING, "visit", "job", 3).draft
    val other = Route(Page.READING, "next", "job", 2).draft
    val current = Route(Page.REPAIR, "job", "unit", 3).draft
    val manual = Route(Page.REPAIR, "job", "unit", 2).draft
    val site = Route(Page.IDENTIFY, "job", "", 1).draft

    @Test
    fun confirmTheExactWorkAfterRestartAndKeepOtherVisits() = runBlocking {
        for (action in listOf("abandon", "close", "cancel")) {
            val api = ServiceStub()
            val work = api.restore()
            val ending = action == "abandon"
            val cancel = action == "cancel"
            work.store("/sessions/visit", visit)
            for (key in listOf(reading, newer, other)) work.saveDraft(
                key,
                obj("reading" to "3.", "unit" to "V"),
            )
            work.saveDraft(
                current,
                obj("_evidence" to "visit\nclear\n\n", "action" to "Checked filter"),
            )
            work.saveDraft(
                manual,
                obj("_evidence" to "\nclear\n\n", "notes" to "Earlier manual report"),
            )
            work.saveDraft(
                site,
                obj("_jobSite" to "job", "site" to "Bakery", "mode" to "new", "serial" to "Keep me"),
            )
            val row =
                if (cancel) change("job", "/jobs/job/cancel", obj(), version = 3)
                else
                    change(
                        "visit",
                        "/sessions/visit/$action",
                        if (ending) obj("event_id" to "end", "reason" to "escalated")
                        else obj("fix_record" to obj("id" to "repair")),
                    )
            val receipt =
                if (cancel) obj("id" to "job", "status" to "cancelled", "version" to 4)
                else if (ending) visit.adding(obj("status" to "abandoned"))
                else
                    obj(
                        "id" to "repair",
                        "job_id" to "job",
                        "session_id" to "visit",
                        "asset_id" to "unit",
                        "version" to 1,
                        "confirmed_by" to "tech",
                        "root_cause" to "Filter",
                    )
            work.enqueue(listOf(row))
            assertTrue(work.drafts.has(reading))
            assertTrue(work.drafts.has(current))
            val restarted = api.restore()
            restarted.saveDraft(newer, obj("reading" to "3.7", "unit" to "V"))
            api.request = { _, sent ->
                assertEquals(
                    row.keys().asSequence().toSet(),
                    sent!!.rows("mutations").single().keys().asSequence().toSet(),
                )
                obj(
                    "results" to
                        JSONArray().put(obj("id" to row.id, "body" to receipt, "status" to 200))
                )
            }
            restarted.sync()
            val saved = api.restore()
            assertTrue(saved.queue.isEmpty())
            assertEquals(cancel, saved.drafts.has(reading))
            assertEquals(cancel, saved.drafts.has(current))
            assertEquals(ending, saved.drafts.has(manual))
            assertEquals("3.7", saved.drafts.obj(newer).str("reading"))
            assertEquals("3.", saved.drafts.obj(other).str("reading"))
            assertEquals(if (ending) "Bakery" else "", saved.drafts.obj(site).str("site"))
            assertEquals("Keep me", saved.drafts.obj(site).str("serial"))
        }
    }

    @Test
    fun afterExpiryRejectCrossJobReplyAndKeepDraftUntilConfirmed() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store("/sessions/visit", visit)
        work.saveDraft(manual, obj("notes" to "On this job"))
        val row = change("visit", "/sessions/visit/close", obj("fix_record" to obj("id" to "fix")))
        work.enqueue(listOf(row), draft = current)
        api.request = { _, _ -> throw ServiceError(401, "Sign in") }
        try {
            work.get("/me")
            fail()
        } catch (_: ServiceError) {}
        assertFalse(work.signedIn)
        assertTrue(api.restore("other").queue.isEmpty())
        val resumed = api.restore()
        assertEquals(0, resumed.cached("/sessions/visit").length())
        val staged = resumed.queue.single()
        val saved =
            obj(
                "id" to "fix",
                "job_id" to "job",
                "session_id" to "visit",
                "asset_id" to "unit",
                "version" to 1,
                "confirmed_by" to "tech",
                "root_cause" to "Filter",
            )
        assertFalse(validReceipt(staged, saved.adding(obj("job_id" to "other"))))
        assertFalse(validReceipt(staged, saved.adding(obj("asset_id" to "other"))))
        assertTrue(validReceipt(staged, saved))
        assertTrue(
            confirmedDrafts(
                    resumed.drafts,
                    listOf(staged),
                    listOf(obj("id" to row.id, "status" to 409)),
                )
                .has(manual)
        )
        api.request = { _, _ ->
            obj("results" to JSONArray().put(obj("id" to row.id, "body" to saved, "status" to 201)))
        }
        resumed.sync()
        assertTrue(resumed.queue.isEmpty())
        assertFalse(api.restore().drafts.has(manual))
    }
}
