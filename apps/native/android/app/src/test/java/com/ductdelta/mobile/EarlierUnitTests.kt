package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class EarlierUnitTests {
    private val s = UnitConflictTestsData()
    private val key = "earlier:" + uuid7()
    private val part
        get() =
            obj(
                "key" to "row-9",
                "part_number" to "CAP",
                "quantity" to "1.",
                "description" to "  Fan cap",
            )

    private val form
        get() =
            obj(
                "symptom" to "Drip",
                "root_cause" to "Seal",
                "action" to "Check hose",
                "notes" to "For office",
                "parts" to JSONArray().put(part),
                "refrigerant" to JSONArray(),
                "unitRefrigerant" to "R410A",
                "service_result" to "unverified",
                "verificationFor" to "unverified",
                "verification" to "No power",
                "otherVerification" to "Pressure rising",
                "fault_codes" to JSONArray().put("P2"),
                "pendingCode" to " X, r ",
            )

    private val data
        get() =
            obj(
                "kind" to "job",
                "id" to s.job,
                "assetId" to s.entered.id,
                "proposal" to JSONObject.NULL,
                "after" to JSONObject.NULL,
                "evidence" to JSONObject.NULL,
                "fixCount" to 0,
                "form" to form,
            )

    private fun keep(work: Workspace, item: Record) {
        work.saveDraft(key, obj("name" to "repair:job:" + s.job, "original" to item.toString()))
    }

    @Test
    fun reviewCopiesOnlyTheDisplayedEarlierDraftAndKeepsItsArchive() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store("/jobs/" + s.job, s.order)
        work.enqueue(listOf(s.refused, s.selection))
        val basic = requireNotNull(work.unitReplacement(s.job))
        keep(work, data)
        val check = requireNotNull(work.unitReplacement(s.job))
        assertNotEquals(check.approval, basic.approval)
        assertEquals("1.", check.fields?.get("qty0"))
        assertEquals(" X, r ", check.fields?.get("pendingCode"))
        assertEquals("No power", check.fields?.get("unverified"))
        api.request = { path, _ -> if (path == "/jobs/" + s.job) s.order else s.existing }
        keep(work, data.put("form", form.put("pendingCode", " E1")))
        assertTrue(runCatching { work.replaceUnit(check.approval) }.isFailure)
        val changed = requireNotNull(work.unitReplacement(s.job))
        work.replaceUnit(changed.approval)
        val copy = api.restore()
        assertEquals(listOf("PATCH"), copy.queue.map { it.str("method") })
        assertTrue(copy.drafts.obj(key).str("original").contains("Pressure rising"))
        val moved = copy.drafts.obj(s.target.draft)
        assertEquals(" E1", moved.str("pendingCode"))
        assertEquals("  Fan cap", moved.str("desc0"))
        assertEquals("Pressure rising", moved.str("restored"))
        assertEquals("unverified", moved.str("result"))
        assertEquals("\nclear\n\n", moved.str("_evidence"))
        assertEquals("0", moved.str("_fixCount"))
    }

    @Test
    fun anotherUnitUnknownContentOrSecondDraftCannotMove() = runBlocking {
        val work = ServiceStub().restore()
        work.store("/jobs/" + s.job, s.order)
        work.enqueue(listOf(s.refused, s.selection))
        for (item in
            listOf(
                data.put("assetId", uuid7()),
                data.put("proposal", 3),
                data.put("extra", "unknown"),
                data.put("fixCount", 1),
                data.put("technicianStopped", true),
                data.put("form", form.put("image", "ref")),
                data.put("form", form.put("parts", JSONArray().put(part.put("evidence", "ref")))),
            )) {
            keep(work, item)
            assertNull(work.unitReplacement(s.job))
        }
        keep(work, data)
        work.saveDraft(s.source.draft, obj("notes" to "Draft"))
        assertNull(work.unitReplacement(s.job))
        work.saveDraft(s.source.draft, null)
        work.enqueue(listOf(s.report))
        assertNull(work.unitReplacement(s.job))
    }
}
