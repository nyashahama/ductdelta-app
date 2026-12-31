package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class UnitReplacementTests {
    @Test
    fun confirmationRepeatsOnlyTheDifferencesEvenWhenTheSiteNamesMatch() = runBlocking {
        val s = UnitConflictTestsData()
        suspend fun checkMatch(site: String, model: String, warning: String?) {
            val work = ServiceStub().restore()
            work.store("/jobs/" + s.job, s.order)
            val existing =
                s.existing.adding(
                    obj(
                        "site_id" to site,
                        "site_name" to "Market",
                        "site_address" to "15 Pond",
                        "model_text" to model,
                    )
                )
            work.enqueue(listOf(s.refused.adding(obj("existing_unit" to existing)), s.selection))
            val review = requireNotNull(work.unitReplacement(s.job))
            assertEquals("Use existing unit", review.actionLabel)
            assertEquals(
                listOfNotNull(warning, review.destination, UnitStrings.replaceLocal)
                    .joinToString("\n\n"),
                review.confirmation,
            )
        }

        val same = s.entered.str("site_id")
        val other = s.existing.str("site_id")
        checkMatch(same, "a1", null)
        checkMatch(other, "A1", "The site differs from your entry.")
        checkMatch(same, "B3", "The model differs from your entry.")
        checkMatch(other, "B3", "The site and model differ from your entry.")
    }

    @Test
    fun missingPreviewUsesOnlyTheJobsExactSiteAndStampsTheAddress() = runBlocking {
        val s = UnitConflictTestsData()
        val work = ServiceStub().restore()
        work.store("/jobs/" + s.job, s.order)
        val selection = s.selection.also { it.remove("unit_preview") }
        work.enqueue(listOf(s.refused, selection))
        val key = Route(Page.IDENTIFY, s.job, "", 1).draft
        val site =
            obj(
                "siteId" to uuid7(),
                "_jobSite" to s.job,
                "mode" to "new",
                "site" to "Ridge",
                "address" to "12 Brown",
            )
        work.saveDraft(key, site)
        val unknown = requireNotNull(work.unitReplacement(s.job))
        assertTrue(unknown.entered.str("site_name").isEmpty())
        work.saveDraft(key, site.put("siteId", s.entered.str("site_id")))
        val review = requireNotNull(work.unitReplacement(s.job))
        assertEquals("Ridge", review.entered.str("site_name"))
        assertEquals("12 Brown", review.entered.str("site_address"))
        assertEquals("B3 · S/N 321\nRidge · 10 Brown", review.destination)
        assertNotEquals(review.approval, unknown.approval)
        work.saveDraft(key, site.put("address", "15 Brown"))
        assertNotEquals(work.unitReplacement(s.job)?.approval, review.approval)
        work.saveDraft(key, null)
        val record =
            obj(
                "id" to s.entered.str("site_id"),
                "name" to "Ridge",
                "kind" to "existing",
                "address" to "19 Brown",
                "version" to 2,
            )
        work.saveDraft(
            "earlier:" + uuid7(),
            obj("name" to "site:" + s.job, "original" to record.toString()),
        )
        assertEquals("19 Brown", work.unitReplacement(s.job)?.entered?.str("site_address"))
    }

    @Test
    fun reviewKeepsTypedFieldsAndRejectsAnotherRepairOrChangedWorkOrder() = runBlocking {
        val work = ServiceStub().restore()
        val s = UnitConflictTestsData()
        work.store("/jobs/" + s.job, s.order)
        work.enqueue(listOf(s.refused, s.selection))
        val basic = requireNotNull(work.unitReplacement(s.job))
        assertEquals("Market", basic.entered.str("site_name"))
        assertEquals("Ridge", basic.existing.str("site_name"))
        assertEquals(s.target, basic.target)
        assertNull(basic.fields)
        work.saveDraft(s.source.draft, Record(s.fields))
        val review = requireNotNull(work.unitReplacement(s.job))
        assertNotEquals(review.approval, basic.approval)
        assertEquals(s.fields, review.fields)
        work.saveDraft(s.source.draft, Record(s.fields + ("pendingCode" to "E9")))
        assertNotEquals(review.approval, work.unitReplacement(s.job)?.approval)
        work.saveDraft(s.target.draft, Record(s.fields))
        assertNull(work.unitReplacement(s.job))
        work.saveDraft(s.target.draft, null)
        work.store("/jobs/" + s.job, s.order.adding(obj("version" to 3)))
        assertNull(work.unitReplacement(s.job))
    }

    @Test
    fun rejectsHiddenDraftFieldsAndUnrelatedWork() = runBlocking {
        val s = UnitConflictTestsData()
        val work = ServiceStub().restore()
        work.store("/jobs/" + s.job, s.order)
        work.enqueue(listOf(s.refused, s.selection))
        for (extra in
            listOf(
                "_plate" to "hidden",
                "qty10" to "4",
                "accepted" to "yes",
                "_fixCount" to "1",
                "_evidence" to "another",
                "unknown" to "value",
            )) {
            work.saveDraft(s.source.draft, Record(s.fields + extra))
            assertNull(extra.first, work.unitReplacement(s.job))
        }
        work.saveDraft(s.source.draft, null)
        work.store(
            "/jobs/" + s.job,
            s.order.adding(obj("assigned_to" to "someone-else", "version" to 3)),
        )
        assertNull(work.unitReplacement(s.job))
    }

    @Test
    fun restoreOnlyAnExactManualFirstClose() = runBlocking {
        val s = UnitConflictTestsData()
        val work = ServiceStub().restore()
        work.store("/jobs/" + s.job, s.order)
        work.enqueue(listOf(s.refused, s.selection, s.report))
        val review = requireNotNull(work.unitReplacement(s.job))
        assertEquals("E9", review.fields?.get("codes"))
        assertEquals("Tightened", review.fields?.get("action"))
        assertEquals("Running", review.fields?.get("restored"))
        assertEquals("For office", review.fields?.get("notes"))
        assertEquals("0", review.fields?.get("_fixCount"))
        work.saveDraft(s.source.draft, Record(s.fields))
        assertNull(work.unitReplacement(s.job))
    }
}

class UnitConflictTestsData {
    val job = uuid7()
    val entered =
        obj(
            "id" to uuid7(),
            "site_id" to uuid7(),
            "manufacturer_text" to "North",
            "model_text" to "A1",
            "serial" to "321",
        )
    val existing =
        obj(
            "id" to uuid7(),
            "site_id" to uuid7(),
            "manufacturer_text" to "North",
            "model_text" to "B3",
            "serial" to "321",
            "version" to 2,
            "site_version" to 3,
            "site_name" to "Ridge",
            "site_address" to "10 Brown",
        )
    val order =
        obj(
            "id" to job,
            "assigned_to" to "tech",
            "version" to 2,
            "status" to "open",
            "reported_fault" to "Drip",
        )
    val refused =
        change(job, "/assets", entered)
            .adding(obj("status" to 409, "error" to "Conflict", "existing_unit" to existing))
    val selection =
        change(job, "/jobs/" + job, obj("asset_id" to entered.id), "PATCH", 2)
            .put(
                "unit_preview",
                entered.adding(obj("site_name" to "Market", "site_address" to "15 Pond")),
            )
    val fix =
        obj(
            "id" to uuid7(),
            "symptom" to "Drip",
            "accepted_brain_conclusion" to false,
            "root_cause" to "Seal",
            "action" to "Tightened",
            "service_result" to "restored",
            "notes" to "Verification: Running\nFor office",
            "fault_codes" to JSONArray().put("E9"),
            "parts_used" to JSONArray(),
            "refrigerant" to JSONArray(),
        )
    val report =
        change(
            job,
            "/jobs/" + job + "/close",
            obj("expected_asset_id" to entered.id, "expected_fix_count" to 0, "fix_record" to fix),
        )
    val source = Route(Page.REPAIR, job, entered.id, 3)
    val target = Route(Page.REPAIR, job, existing.id, 3)
    val fields =
        mapOf(
            "pendingCode" to " X5 ",
            "parts" to "1",
            "part0" to "S",
            "qty0" to "1.",
            "_fixCount" to "0",
            "_evidence" to "\nclear\n\n",
        )
}
