package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ConflictReviewTests {
    private val job =
        obj("id" to "job", "assigned_to" to "tech", "status" to "open", "version" to 3)
    private val unit =
        obj(
            "id" to "unit",
            "manufacturer_text" to "North",
            "model_text" to "M",
            "serial" to "A_09",
            "site_id" to "site",
        )
    private val report =
        obj(
            "id" to "private-report-id",
            "accepted_brain_conclusion" to false,
            "root_cause" to "Fuse",
            "action" to "Replaced",
            "service_result" to "restored",
            "notes" to "Verification: Test failed\nDo not restart",
            "fault_codes" to JSONArray(listOf("F1", "F2")),
            "parts_used" to
                JSONArray()
                    .put(obj("part_number" to "a_03", "quantity" to 2.5, "description" to "Fuse")),
            "refrigerant" to
                JSONArray()
                    .put(obj("refrigerant" to "R-410A", "recovered_lb" to 0, "charged_lb" to 1.25)),
        )
    private val assigned = job.adding(obj("asset_id" to "unit", "asset" to unit))
    private val patch =
        json(report.toString()).also {
            it.remove("id")
            it.remove("accepted_brain_conclusion")
        }
    private val saved =
        obj(
            "id" to "fix",
            "confirmed_by" to "tech",
            "job_id" to "job",
            "asset_id" to "unit",
            "version" to 2,
            "editable_until" to "2099-05-01T00:00:00Z",
        )

    private fun rejected(row: Record, status: Int = 422) =
        row.adding(obj("status" to status, "error" to "Review"))

    private fun techPlan(
        row: Record,
        queue: List<Record>,
        drafts: Record,
        user: String,
        job: Record,
        visit: Record,
        report: Record = obj(),
    ): ConflictDraft? {
        val origin = "https://field.example.test"
        val profile =
            obj(
                "origin" to origin,
                "token" to "test",
                "expires_at" to "2099-01-01T00:00:00Z",
                "tenant" to obj("id" to "team"),
                "user" to obj("id" to user, "role" to "tech", "active" to true),
            )
        return conflictDraft(row, queue, drafts, user, job, visit, report) { item, route ->
            reportEditAccess(item, route, origin, profile)
        }
    }

    @Test
    fun onlyTheDisplayedRefusalCanBecomeANewJob() {
        val original = change("job", "/jobs", obj("id" to "job", "reported_fault" to "Motor  2"))
        val row = rejected(original)
        val draft = requireNotNull(techPlan(row, listOf(row), obj(), "tech", obj(), obj()))
        assertEquals(Route(Page.NEW), draft.route)
        assertEquals(mapOf("fault" to "Motor  2"), draft.fields)
        assertEquals(setOf(row.id), draft.removeIDs)
        assertTrue(draft.removeDraft.isEmpty())
        assertNull(conflictReview(original))
        assertNull(
            techPlan(
                row,
                listOf(row),
                obj(draft.route.draft to obj("fault" to "New")),
                "tech",
                obj(),
                obj(),
            )
        )
        assertNull(techPlan(row, listOf(row), obj(), "", obj(), obj()))
        for (rows in
            listOf(
                listOf(original),
                listOf(row, row),
                listOf(row, change("job", "/jobs/job/cancel", obj())),
                listOf(row.adding(obj("body" to obj("id" to "job", "reported_fault" to "Changed")))),
            )) {
            assertNull(techPlan(row, rows, obj(), "tech", obj(), obj()))
        }
        for (code in listOf(403, 404, 408, 409, 412, 424, 429, 503)) {
            val other = rejected(original, code)
            assertNull(techPlan(other, listOf(other), obj(), "tech", obj(), obj()))
        }
    }

    @Test
    fun newJobMovesOnlyItsOriginalSiteChoice() {
        val id = uuid7()
        val siteID = uuid7()
        val key = Route(Page.IDENTIFY, id, "", 1).draft
        val site = obj("id" to siteID, "name" to "Depot", "address" to "West", "version" to 2)
        val row = rejected(change(id, "/jobs", obj("id" to id)).put("site_preview", site))
        val fields =
            mapOf(
                "site" to "Depot",
                "address" to "West",
                "siteId" to siteID,
                "selectedSite" to "Depot",
                "siteVersion" to "2",
            )
        val handoff = fields + mapOf("_jobSite" to id, "mode" to "new")
        val draft =
            requireNotNull(
                techPlan(row, listOf(row), obj(key to Record(handoff)), "tech", obj(), obj())
            )
        assertEquals(Route(Page.NEW), draft.route)
        assertEquals(key, draft.removeDraft)
        assertEquals(fields, draft.fields)
        for (extra in
            listOf("_jobSite" to "other", "address" to "Edited", "serial" to "Saved unit")) {
            assertNull(
                techPlan(
                    row,
                    listOf(row),
                    obj(key to Record(handoff + extra)),
                    "tech",
                    obj(),
                    obj(),
                )
            )
        }
        assertNull(techPlan(row, listOf(row), obj(), "tech", obj(), obj()))
    }

    @Test
    fun unitAndItsExactHeldSelectionMoveTogether() {
        val row = rejected(change("job", "/assets", unit), 409)
        val link =
            change("job", "/jobs/job", obj("asset_id" to "unit"), "PATCH", 3)
                .put(
                    "unit_preview",
                    unit.adding(obj("site_name" to "Ridge", "site_address" to "West")),
                )
        val draft = requireNotNull(techPlan(row, listOf(row, link), obj(), "tech", job, obj()))
        assertEquals(Route(Page.IDENTIFY, "job", "", 3), draft.route)
        assertEquals(setOf(row.id, link.id), draft.removeIDs)
        assertEquals("existing", draft.fields["mode"])
        assertEquals("A_09", draft.fields["unit"])
        assertEquals("North", draft.fields["manufacturer"])
        assertEquals("Ridge", draft.fields["selectedSite"])
        assertEquals("site", draft.fields["siteId"])
        assertNull(techPlan(row, listOf(row, link), obj(), "other", job, obj()))
        assertNull(
            techPlan(row, listOf(row, link), obj(), "tech", job.adding(obj("version" to 4)), obj())
        )
        val photo = row.adding(obj("blob" to "photo"))
        assertNull(techPlan(photo, listOf(photo, link), obj(), "tech", job, obj()))
        for (rows in
            listOf(
                listOf(link, row),
                listOf(row),
                listOf(row, link, change("job", "/jobs/job/close", obj())),
                listOf(row, link.adding(obj("body" to obj("asset_id" to "other")))),
                listOf(row, rejected(link, 412)),
                listOf(
                    row,
                    link.adding(obj("unit_preview" to unit.adding(obj("serial" to "mismatch")))),
                ),
            )) {
            assertNull(techPlan(row, rows, obj(), "tech", job, obj()))
        }
    }

    @Test
    fun refusedReportKeepsWorkButRequiresANewDecision() {
        val body =
            obj("expected_asset_id" to "unit", "expected_fix_count" to 0, "fix_record" to report)
        val row = rejected(change("job", "/jobs/job/close", body))
        val text = requireNotNull(conflictReview(row)).text
        for (value in listOf("Needs review", "Do not restart", "a_03", "1.25", "F2")) assertTrue(
            text.contains(value)
        )
        assertFalse(text.contains("private-report-id"))
        val draft = requireNotNull(techPlan(row, listOf(row), obj(), "tech", assigned, obj()))
        assertEquals(Route(Page.REPAIR, "job", "unit", 3), draft.route)
        assertEquals("2.5", draft.fields["qty0"])
        assertEquals("1.25", draft.fields["charged0"])
        assertEquals("F1, F2", draft.fields["codes"])
        assertEquals("Do not restart", draft.fields["notes"])
        for (key in listOf("id", "result", "restored", "accepted", "after", "proposal")) assertNull(
            draft.fields[key]
        )
        for (changed in
            listOf(
                assigned.adding(obj("assigned_to" to "other")),
                assigned.adding(obj("asset_id" to "other")),
                assigned.adding(obj("fix_record_ids" to JSONArray().put("new"))),
                assigned.adding(obj("status" to "closed")),
            )) {
            assertNull(techPlan(row, listOf(row), obj(), "tech", changed, obj()))
        }
        for (extra in
            listOf(
                obj("new_field" to "unknown"),
                obj("accepted_brain_conclusion" to true),
                obj("parts_used" to JSONArray().put("broken")),
                obj("notes" to 42),
            )) {
            val unsafe =
                rejected(
                    change(
                        "job",
                        "/jobs/job/close",
                        body.adding(obj("fix_record" to report.adding(extra))),
                    )
                )
            assertNull(techPlan(unsafe, listOf(unsafe), obj(), "tech", assigned, obj()))
        }
    }

    @Test
    fun visitAndReportEditNeverRetarget() {
        val visit = obj("id" to "visit", "job_id" to "job", "status" to "active")
        val current = assigned.adding(obj("session" to visit))
        val row = rejected(change("visit", "/sessions/visit/close", obj("fix_record" to report)))
        assertEquals("visit", conflictReview(row)?.session)
        val repair = requireNotNull(techPlan(row, listOf(row), obj(), "tech", current, visit))
        assertEquals(Route(Page.REPAIR, "job", "unit", 3), repair.route)
        assertFalse(earlierReport(Record(repair.fields), current))
        assertEquals("0", repair.fields["_fixCount"])
        assertNull(
            techPlan(
                row,
                listOf(row),
                obj(),
                "tech",
                current,
                visit.adding(obj("job_id" to "other")),
            )
        )
        assertNull(techPlan(row, listOf(row), obj(), "tech", assigned, visit))
        val edit = rejected(change("fix", "/fix-records/fix", patch, "PATCH", 2))
        assertEquals(
            Route(Page.EDIT, "fix", "unit", 2),
            techPlan(edit, listOf(edit), obj(), "tech", assigned, obj(), saved)?.route,
        )
        for (changed in
            listOf(
                saved.adding(obj("version" to 3)),
                saved.adding(obj("confirmed_by" to "other")),
                saved.adding(obj("reviewed_at" to "today")),
                saved.adding(obj("reviewed_by" to "lead")),
                saved.adding(obj("editable_until" to "2000-01-01T00:00:00Z")),
            )) {
            assertNull(techPlan(edit, listOf(edit), obj(), "tech", assigned, obj(), changed))
        }
    }

    @Test
    fun onlyAnExactUncontestedEditCanMoveToDraft() {
        val guided = saved.adding(obj("session_id" to "visit"))
        val edit = rejected(editChange(guided, patch))
        val route = Route(Page.EDIT, "fix", "unit", 2)
        assertEquals(
            route,
            techPlan(edit, listOf(edit), obj(), "tech", obj(), obj(), guided)?.route,
        )
        assertNull(
            techPlan(
                edit,
                listOf(edit),
                obj(route.draft to obj("action" to "New")),
                "tech",
                obj(),
                obj(),
                guided,
            )
        )
        val changed = edit.adding(obj("body" to patch.adding(obj("action" to "Other"))))
        assertNull(techPlan(edit, listOf(changed), obj(), "tech", obj(), obj(), guided))
        for (pending in
            listOf(
                change("job", "/jobs/job/cancel", obj()),
                event("visit", "note", obj("text" to "Wait")),
                change("another", "/jobs/another/close", obj("fix_record" to obj("id" to "fix"))),
            )) {
            assertNull(techPlan(edit, listOf(edit, pending), obj(), "tech", obj(), obj(), guided))
        }
        for (change in
            listOf(
                obj("status" to 403),
                obj("status" to 412),
                obj("if_match" to "2"),
                obj("code" to "forbidden"),
                obj("error" to ""),
                obj("edit_source" to JSONObject.NULL),
                obj("edit_source" to edit.obj("edit_source").adding(obj("version" to 1))),
            )) {
            val invalid = edit.adding(change)
            assertNull(techPlan(invalid, listOf(invalid), obj(), "tech", obj(), obj(), guided))
        }
        val manual = rejected(editChange(saved, patch))
        assertEquals(
            route,
            techPlan(manual, listOf(manual), obj(), "tech", obj(), obj(), saved)?.route,
        )
        assertNull(techPlan(manual, listOf(manual), obj(), "tech", obj(), obj(), guided))
    }

    @Test
    fun recoverLegacyEditUsesTheLiveReportWithoutAnAssignment() = runBlocking {
        for (role in listOf("tech", "lead", "admin")) {
            val api = ServiceStub()
            val work = api.restore(role, role)
            val edit = rejected(change("fix", "/fix-records/fix", patch, "PATCH", 2))
            work.enqueue(listOf(edit))
            val old = saved.adding(obj("current_for_job" to false, "assigned_to" to "another"))
            val live =
                if (role == "tech") old
                else
                    old.adding(
                        obj("reviewed_by" to "other", "editable_until" to "2000-01-01T00:00:00Z")
                    )
            val reads = mutableListOf<String>()
            api.request = { path, body ->
                reads.add(path)
                assertNull(body)
                live
            }
            val route = work.recoverChange(edit, work.epoch)
            assertEquals(listOf("/fix-records/fix"), reads)
            assertEquals(Route(Page.EDIT, "fix", "unit", 2), route)
            val again = api.restore(role, role)
            assertTrue(again.queue.isEmpty())
            val draft = again.drafts.obj(route.draft)
            assertEquals("Replaced", draft.str("action"))
            assertEquals("Test failed", draft.str("_previousVerification"))
            assertFalse(draft.has("_editRequest"))
            assertFalse(draft.has("result"))
        }
    }

    @Test
    fun failedReportCheckLeavesTheReviewedEditInSync() = runBlocking {
        val api = ServiceStub()
        val work = api.restore("reviewer", "lead")
        val source = saved.adding(obj("session_id" to "visit"))
        val edit = rejected(editChange(source, patch))
        work.enqueue(listOf(edit))
        for (change in
            listOf(
                obj("version" to 3),
                obj("id" to "other"),
                obj("job_id" to "other"),
                obj("asset_id" to "other"),
                obj("session_id" to "other"),
                obj("session_id" to JSONObject.NULL),
                obj("tenant_id" to "other"),
                obj("refused" to true),
                obj("saved" to true),
                obj("pending" to true),
                obj(),
            )) {
            api.request = { _, _ ->
                if (change.length() == 0) throw ServiceError(403, "Denied")
                source.adding(change)
            }
            assertTrue(
                change.toString(),
                runCatching { work.recoverChange(edit, work.epoch) }.isFailure,
            )
            assertEquals(listOf(edit.id), work.queue.map { it.id })
            assertEquals(0, work.drafts.length())
        }
        val again = api.restore("reviewer", "lead")
        assertEquals("visit", again.queue.single().obj("edit_source").str("session_id"))
        assertEquals(0, again.drafts.length())
    }

    @Test
    fun unknownChangesRemainReviewableWithoutExposingKeys() {
        val row =
            rejected(
                event(
                    "visit",
                    "photo",
                    obj("key" to "private/object", "text" to "Field observation"),
                ),
                409,
            )
        val review = requireNotNull(conflictReview(row))
        assertFalse(review.canRecover)
        assertTrue(review.text.contains("Field observation"))
        assertFalse(review.text.contains("private/object"))
        assertFalse(review.text.contains(row.id))
        assertNull(techPlan(row, listOf(row), obj(), "tech", assigned, obj()))
    }
}
