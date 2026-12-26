package com.ductdelta.mobile

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class CheckCorrectionTests {
    private val job =
        obj(
            "id" to "job",
            "status" to "open",
            "version" to 3,
            "assigned_to" to "tech",
            "asset_id" to "unit",
            "asset" to
                obj(
                    "id" to "unit",
                    "site_name" to "Depot",
                    "serial" to "A201",
                    "site_address" to "Private road",
                ),
            "fix_record_ids" to JSONArray().put("prior"),
        )
    private val visit =
        obj(
            "id" to "visit",
            "job_id" to "job",
            "status" to "active",
            "equipment_at_start" to obj("id" to "unit"),
        )
    private val reading = "Repair check (step 3, ref 5): 1 Pa before, 2 Pa after.\n"

    private fun refused(guided: Boolean = false, extra: Record = obj()): Record {
        val fix =
            obj(
                "id" to "hidden-fix",
                "symptom" to "Noise",
                "root_cause" to "Grille",
                "action" to "Secured grille",
                "service_result" to "restored",
                "notes" to
                    (if (guided) reading else "") +
                        "Verification: Test failed.\nAsk lead\n  Keep spacing",
                "accepted_brain_conclusion" to guided,
                "fault_codes" to JSONArray().put("F1"),
                "parts_used" to JSONArray().put(obj("part_number" to "SC-10", "quantity" to 2)),
                "refrigerant" to
                    JSONArray()
                        .put(
                            obj(
                                "refrigerant" to "R-410A",
                                "recovered_lb" to 0.25,
                                "charged_lb" to 0,
                            )
                        ),
            )
        val body =
            if (guided) obj() else obj("expected_asset_id" to "unit", "expected_fix_count" to 1)
        body.put("fix_record", fix.adding(extra))
        return change(
                if (guided) "visit" else "job",
                if (guided) "/sessions/visit/close" else "/jobs/job/close",
                body,
            )
            .put("status", 422)
            .put("error", "Review")
    }

    @Test
    fun offlineCorrectionRechecksOwnerAndKeepsQueuePosition() =
        kotlinx.coroutines.runBlocking {
            val api = ServiceStub()
            val work = api.restore()
            val first = change("new", "/jobs", obj("id" to "new", "reported_fault" to "Leaks"))
            val last = change("end", "/jobs", obj("id" to "end", "reported_fault" to "Smoke"))
            val row = refused()
            work.store("/jobs/job", job)
            work.enqueue(listOf(first, row, last))
            val review = requireNotNull(work.correction(row.id))
            assertNull(work.correction(row.id, "other"))
            assertEquals(listOf(review), work.corrections("job"))
            assertEquals(listOf(first.id, row.id, last.id), api.restore().queue.map { it.id })
            assertTrue(
                runCatching { work.correct(review, work.epoch + 1, "unverified", "Site closed") }
                    .isFailure
            )
            work.store("/jobs/job", job.adding(obj("version" to 4)))
            assertTrue(
                runCatching { work.correct(review, work.epoch, "unverified", "Site closed") }
                    .isFailure
            )
            val current = requireNotNull(work.correction(row.id))
            work.correct(current, work.epoch, "unverified", "Site closed")
            assertTrue(
                runCatching { work.correct(current, work.epoch, "unverified", "Site closed") }
                    .isFailure
            )
            val again = api.restore()
            assertEquals(3, again.queue.size)
            assertEquals(first.id, again.queue.first().id)
            assertEquals(last.id, again.queue.last().id)
            assertNotEquals(row.id, again.queue[1].id)
            assertEquals(
                "unverified",
                again.queue[1].obj("body").obj("fix_record").str("service_result"),
            )
            assertTrue(again.corrections().isEmpty())
        }

    @Test
    fun guidedCorrectionFindsOnlyTheActiveVisit() =
        kotlinx.coroutines.runBlocking {
            val work = ServiceStub().restore()
            val row = refused(true)
            work.store("/jobs/job", job.adding(obj("status" to "in_progress", "session" to visit)))
            work.store("/sessions/visit", visit)
            work.enqueue(listOf(row))
            assertEquals("job", work.correction(row.id)?.job)
            assertEquals("visit", work.corrections("job").firstOrNull()?.session)
            work.store("/sessions/visit", visit.adding(obj("status" to "closed")))
            assertNull(work.correction(row.id))
        }

    @Test
    fun correctionOnlyReplacesEvidenceAndIDsOnce() {
        for (guided in listOf(false, true)) {
            val row = refused(guided)
            val detail = if (guided) visit else obj()
            val current =
                if (guided) job.adding(obj("status" to "in_progress", "session" to visit)) else job
            val review = requireNotNull(checkCorrection(row, listOf(row), "tech", current, detail))
            assertEquals("Depot", review.site)
            assertEquals("A201", review.serial)
            for (value in
                listOf("Needs review", "Secured grille", "Test failed.", "SC-10")) assertTrue(
                value in review.text
            )
            for (value in listOf("Private road", "hidden-fix", row.id)) assertFalse(
                value in review.text
            )
            val next =
                requireNotNull(
                    correctedCheck(
                        review,
                        listOf(row),
                        "tech",
                        current,
                        detail,
                        "unverified",
                        "Access\n  ended",
                    )
                )
            val original = row.obj("body")
            val fix = next.obj("body").obj("fix_record")
            assertNotEquals(row.id, next.id)
            assertNotEquals("hidden-fix", fix.id)
            assertEquals(next.id, next.str("idempotency_key"))
            assertEquals(row.str("path"), next.str("path"))
            assertFalse(next.has("error") || next.has("status"))
            val expected =
                original
                    .obj("fix_record")
                    .adding(
                        obj(
                            "id" to fix.id,
                            "service_result" to "unverified",
                            "notes" to
                                (if (guided) reading else "") +
                                    "Verification: Access ended\nAsk lead\n  Keep spacing",
                        )
                    )
            assertEquals(
                original.adding(obj("fix_record" to expected)).toString(),
                next.obj("body").toString(),
            )
            assertNull(
                correctedCheck(
                    review,
                    listOf(next),
                    "tech",
                    current,
                    detail,
                    "restored",
                    "Ran twice",
                )
            )
        }
    }

    @Test
    fun refusesOtherRequestsAndWorkingChecks() {
        val row = refused()
        for (extra in
            listOf(
                obj("status" to 408),
                obj("status" to 409),
                obj("status" to 412),
                obj("code" to "conflict"),
                obj("blob" to "photo"),
                obj("method" to "PATCH"),
                obj("idempotency_key" to "other"),
                obj("path" to "/v1/jobs/other/close"),
                obj("body" to row.obj("body").adding(obj("unknown" to 1))),
            )) assertFalse(refusedCheck(row.adding(extra)))
        for (extra in
            listOf(
                obj("unknown" to 1),
                obj("fault_codes" to JSONArray().put(1)),
                obj("parts_used" to JSONArray().put(obj("number" to 1))),
                obj("notes" to reading),
                obj("notes" to reading + "Verification: Passed"),
                obj("service_result" to "unknown"),
            )) {
            assertFalse(refusedCheck(refused(true, extra)))
        }
    }

    @Test
    fun rechecksSnapshotOwnerAndAssignment() {
        val row = refused()
        val review = requireNotNull(checkCorrection(row, listOf(row), "tech", job))
        val changed =
            row.adding(obj("body" to refused(false, obj("id" to "other-fix")).obj("body")))
        assertNull(
            correctedCheck(review, listOf(changed), "tech", job, obj(), "restored", "Ran twice")
        )
        assertNull(
            correctedCheck(
                review,
                listOf(row),
                "tech",
                job.adding(obj("version" to 4)),
                obj(),
                "restored",
                "Ran twice",
            )
        )
        for (rows in
            listOf(
                listOf(row, row),
                listOf(row.adding(obj("error" to "Changed"))),
                listOf(row, change("job", "/jobs/job/cancel", obj())),
            )) {
            assertNull(correctedCheck(review, rows, "tech", job, obj(), "restored", "Ran twice"))
        }
        assertNull(
            correctedCheck(
                review,
                listOf(row),
                "other",
                job.adding(obj("assigned_to" to "other")),
                obj(),
                "restored",
                "Ran twice",
            )
        )
        for (extra in
            listOf(
                obj("asset_id" to "other"),
                obj("fix_record_ids" to JSONArray(listOf("new", "prior"))),
                obj("status" to "closed"),
                obj("session" to visit),
            )) assertNull(checkCorrection(row, listOf(row), "tech", job.adding(extra)))
        val guided = refused(true)
        val current = job.adding(obj("session" to visit, "status" to "in_progress"))
        for (extra in
            listOf(
                obj("id" to "other"),
                obj("status" to "closed"),
                obj("equipment_at_start" to obj("id" to "other")),
            )) {
            assertNull(
                checkCorrection(guided, listOf(guided), "tech", current, visit.adding(extra))
            )
        }
    }

    @Test
    fun requiresFreshValidEvidenceEvenWithAReading() {
        val current = job.adding(obj("session" to visit, "status" to "in_progress"))
        for (row in
            listOf(
                refused(true),
                refused(true, obj("notes" to "Verification: Test failed.\n" + "x".repeat(3990))),
            )) {
            val review = requireNotNull(checkCorrection(row, listOf(row), "tech", current, visit))
            for ((choice, text) in
                listOf(
                    "" to "Passed",
                    "restored" to "",
                    "restored" to "Test failed.",
                    "unverified" to "N/A",
                    "unverified" to "Test failed.",
                    "restored" to "Runs\u0000",
                    "restored" to "x".repeat(501),
                )) {
                assertNull(
                    correctedCheck(review, listOf(row), "tech", current, visit, choice, text)
                )
            }
            val replacement =
                correctedCheck(review, listOf(row), "tech", current, visit, "restored", "Ran twice")
            assertEquals(
                row.obj("body").obj("fix_record").str("notes").startsWith(reading),
                replacement != null,
            )
        }
    }

    @Test
    fun refusedEndingKeepsTheOriginalDraftSelection() {
        val row =
            refused()
                .adding(
                    obj(
                        "end_job" to "job",
                        "end_asset" to "unit",
                        "end_drafts" to obj("k" to "original"),
                    )
                )
        val review = requireNotNull(checkCorrection(row, listOf(row), "tech", job))
        val corrected =
            requireNotNull(
                correctedCheck(review, listOf(row), "tech", job, obj(), "restored", "Ran twice")
            )
        assertEquals("original", corrected.obj("end_drafts").str("k"))
        assertEquals("job", corrected.str("end_job"))
        assertEquals("unit", corrected.str("end_asset"))
        for (key in listOf("end_job", "end_asset")) {
            val changed = row.adding(obj(key to "other"))
            assertNull(checkCorrection(changed, listOf(changed), "tech", job))
        }
    }
}
