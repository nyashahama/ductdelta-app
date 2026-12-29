package com.ductdelta.mobile

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class QueuedReportTests {
    private val unit =
        obj(
            "id" to "unit",
            "manufacturer_text" to "Field",
            "model_text" to "T2",
            "serial" to "A1",
            "site_address" to "Private",
        )
    private val job =
        obj(
            "id" to "job",
            "status" to "open",
            "version" to 1,
            "assigned_to" to "tech",
            "asset_id" to "unit",
            "asset" to unit,
            "reported_fault" to "Fan noise",
        )

    private fun close(guided: Boolean = false, extra: Record = obj()): Record {
        val fix =
            obj(
                "id" to "hidden-fix",
                "root_cause" to "Loose  grille",
                "action" to "Secured\ngrille",
                "accepted_brain_conclusion" to guided,
                "service_result" to "restored",
                "notes" to "Verification: Ran twice\nTeam only",
                "fault_codes" to JSONArray(listOf("F1", "F2")),
                "parts_used" to
                    JSONArray()
                        .put(obj("part_number" to "SC", "quantity" to 2, "description" to "Screw")),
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
            if (guided) obj() else obj("expected_asset_id" to "unit", "expected_fix_count" to 0)
        body.put("fix_record", fix.adding(extra))
        return change(
            if (guided) "visit" else "job",
            if (guided) "/sessions/visit/close" else "/jobs/job/close",
            body,
        )
    }

    @Test
    fun officeCopyMatchesTheSavedPreviewAndRechecksAssignment() {
        val api = ServiceStub()
        val work = api.restore()
        val row = close()
        work.store("/jobs/job", job)
        work.enqueue(listOf(row))
        val again = api.restore()
        val shown = requireNotNull(again.queuedReport(row.id))
        assertEquals(
            """
            Unit: Field T2 (S/N A1)
            Symptom: Fan noise
            Fault codes: F1, F2
            Root cause: Loose grille
            Action taken: Secured grille
            Service at visit: Repaired and checked
            Parts used: SC (Screw) x2
            Refrigerant: R-410A recovered 0.25 lb / charged 0 lb
            Notes: Verification: Ran twice Team only
        """
                .trimIndent(),
            shown.office,
        )
        assertEquals(shown.office, again.queuedOffice(shown))
        assertNull(api.restore("other").queuedOffice(shown))
        for (changed in
            listOf(
                obj("assigned_to" to "other"),
                obj("asset_id" to "other", "asset" to unit.adding(obj("id" to "other"))),
                obj("fix_record_ids" to JSONArray().put("confirmed")),
                obj("tenant_id" to "other"),
            )) {
            val fresh = ServiceStub().restore()
            fresh.store("/jobs/job", job.adding(changed).put("version", 2))
            fresh.enqueue(listOf(row))
            assertNull(fresh.queuedReport(row.id))
        }
        again.discard("job")
        assertNull(again.queuedOffice(shown))
    }

    @Test
    fun guidedPreviewChecksEvidenceAndRequiresTheMatchingVisit() {
        val work = ServiceStub().restore()
        val row = close(true, obj("notes" to "Verification: Test failed.\nKeep notes"))
        val session =
            obj(
                "id" to "visit",
                "job_id" to "job",
                "status" to "active",
                "equipment_at_start" to obj("id" to "unit"),
            )
        work.store("/jobs/job", job.adding(obj("status" to "in_progress", "session" to session)))
        work.store(
            "/sessions/visit",
            session.adding(
                obj(
                    "events" to
                        JSONArray()
                            .put(
                                obj(
                                    "kind" to "symptom",
                                    "seq" to 1,
                                    "payload" to obj("text" to "Rattle"),
                                )
                            )
                )
            ),
        )
        work.enqueue(listOf(row))
        val shown = requireNotNull(work.queuedReport(row.id))
        assertTrue("Symptom: Rattle" in shown.office)
        assertTrue("Service at visit: Needs review" in shown.office)
        assertTrue("Verification: Test failed. Keep notes" in shown.office)
        assertFalse("Repaired and checked" in shown.office)
        work.store("/sessions/visit", session.adding(obj("status" to "closed")))
        assertNull(work.queuedOffice(shown))
    }

    @Test
    fun newOfflineAssignmentRequiresAnUnrefusedFirstUnit() {
        val creation = change("job", "/jobs", obj("id" to "job", "reported_fault" to "Noise"))
        val link =
            change("job", "/jobs/job", obj("asset_id" to "unit"), method = "PATCH", version = 1)
                .put("unit_preview", unit)
        val row =
            close(
                false,
                obj("service_result" to "unverified", "notes" to "Verification: Site locked"),
            )
        val work = ServiceStub().restore()
        work.enqueue(listOf(creation, link, row))
        val shown = requireNotNull(work.queuedReport(row.id))
        assertTrue("Symptom: Noise" in shown.office)
        assertTrue("Service at visit: Unable to verify" in shown.office)
        val held = ServiceStub().restore()
        held.enqueue(listOf(creation, link.adding(obj("error" to "Review", "status" to 409)), row))
        assertNull(held.queuedReport(row.id))
    }

    @Test
    fun refusalsAndConfirmedReportsNeverUsePendingCopy() {
        for (extra in
            listOf(
                obj("error" to "Review", "status" to 409),
                obj("status" to 403),
                obj("path" to "/v1/jobs/other/close"),
                obj("method" to "PATCH"),
            )) {
            val work = ServiceStub().restore()
            val row = close().adding(extra)
            work.store("/jobs/job", job)
            work.enqueue(listOf(row))
            assertNull(work.queuedReport(row.id))
        }
        val work = ServiceStub().restore()
        val row = close(false, obj("symptom" to "Rattle", "notes" to "🧰".repeat(1501)))
        work.store("/jobs/job", job)
        work.enqueue(listOf(row))
        val shown = requireNotNull(work.queuedReport(row.id))
        assertEquals(1500, shown.office.codePointCount(0, shown.office.length))
        assertTrue(shown.office.endsWith("…") && "Symptom: Rattle" in shown.office)
        work.store(
            "/fix-records/hidden-fix",
            obj("id" to "hidden-fix", "job_id" to "job", "asset_id" to "unit", "version" to 1),
        )
        assertNull(work.queuedOffice(shown))
    }
}
