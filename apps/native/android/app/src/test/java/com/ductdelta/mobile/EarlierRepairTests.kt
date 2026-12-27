package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class EarlierRepairTests {
    private val jobID = uuid7()
    private val unitID = uuid7()
    private val visitID = uuid7()
    private val source = Route(Page.REPAIR, jobID, unitID, 2)
    private val target = Route(Page.REPAIR, jobID, unitID, 3)
    private val visit
        get() =
            obj("id" to visitID, "job_id" to jobID, "status" to "active", "events" to JSONArray())

    private val job
        get() =
            obj(
                "id" to jobID,
                "assigned_to" to "tech",
                "status" to "in_progress",
                "version" to 3,
                "asset_id" to unitID,
                "asset" to obj("id" to unitID, "serial" to "S123", "site_name" to "Grove Bakery"),
                "session" to visit,
                "fix_record_ids" to JSONArray(),
            )

    private val form =
        obj(
            "notes" to "Compressor rattling",
            "symptom" to "First symptom",
            "action" to "Changed cap",
            "result" to "restored",
            "restored" to "Voltage normal",
            "parts" to "1",
            "part0" to "CAP",
            "qty0" to "1.",
            "pendingCode" to "E-",
            "_fixCount" to "0",
            "_evidence" to "\nclear\n\n",
        )

    @Test
    fun theOriginalDraftIsStillAvailableAsASeparateSavedForm() = runBlocking {
        val work = ServiceStub().restore()
        work.saveDraft(source.draft, form)
        work.store(source.path, job)
        work.store("/sessions/$visitID", visit)
        assertEquals("Compressor rattling", work.drafts.obj(source.draft).str("notes"))
        assertTrue(requireNotNull(work.earlierRepair(source)).canMove)
        assertTrue(work.queue.isEmpty())
        assertFalse(work.drafts.has(target.draft))
    }

    @Test
    fun draftWithoutAUnitOpensTheJobAndKeepsTheRepairReadOnly() = runBlocking {
        val work = ServiceStub().restore()
        val order = obj("id" to jobID, "assigned_to" to "tech", "status" to "open", "version" to 1)
        work.saveDraft(source.draft, form)
        work.saveDraft(
            Route(Page.IDENTIFY, jobID, "", 1).draft,
            obj("_jobSite" to jobID, "mode" to "new", "site" to "West Bakery"),
        )
        work.store(source.path, order)
        work.restore()
        val option = requireNotNull(work.draftChoices(java.time.ZoneOffset.UTC)[source.draft])
        assertEquals("West Bakery\nCheck unit", option.detail)
        assertEquals(Route(Page.JOB, jobID), option.route)
        assertEquals(listOf(source), work.repairLinks(order).earlier)
        val review = requireNotNull(work.earlierRepair(source))
        assertTrue(review.text.contains("Quantity 1."))
        assertTrue(review.text.contains("Compressor rattling"))
        assertFalse(review.canMove)
        assertTrue(runCatching { work.adoptEarlierRepair(review) }.isFailure)
        val changed = order.put("version", 2).put("assigned_to", "other")
        work.store(source.path, changed)
        assertTrue(work.repairLinks(changed).earlier.isEmpty())
        assertNull(work.earlierRepair(source))
        assertEquals("Check job", work.draftChoices(java.time.ZoneOffset.UTC)[source.draft]?.detail)
        assertEquals("Compressor rattling", work.drafts.obj(source.draft).str("notes"))
        assertTrue(work.queue.isEmpty())
    }

    private suspend fun stage(selected: Route = source): Workspace {
        val work = ServiceStub().restore()
        work.store(source.path, job)
        work.store("/sessions/$visitID", visit)
        work.saveDraft(selected.draft, form)
        return work
    }

    @Test
    fun moveIsExplicitAndKeepsUnfinishedInputAcrossRestart() = runBlocking {
        for (selected in listOf(source, target)) {
            val work = stage(selected)
            val review = requireNotNull(work.earlierRepair(selected))
            assertTrue(review.canMove)
            assertTrue(review.sameUnit)
            for (text in
                listOf(
                    "First symptom",
                    "Compressor rattling",
                    "E-",
                    "Quantity 1.",
                    "Voltage normal",
                )) {
                assertTrue(review.text.contains(text))
            }
            assertEquals(target, work.adoptEarlierRepair(review))
            assertThrows(ServiceError::class.java) { work.adoptEarlierRepair(review) }
            work.restore()
            val saved = work.drafts.obj(target.draft)
            for (key in
                listOf("symptom", "notes", "action", "part0", "qty0", "pendingCode", "_fixCount")) {
                assertEquals(form.str(key), saved.str(key))
            }
            for (key in listOf("result", "accepted", "proposal", "after")) assertFalse(
                saved.has(key)
            )
            assertTrue(saved.str("_evidence").startsWith(visitID + "\n"))
            assertNull(work.earlierRepair(target))
            assertFalse(work.drafts.has(source.draft))
            assertTrue(work.queue.isEmpty())
        }
    }

    @Test
    fun destinationEditsAndSessionRacesKeepBothDrafts() = runBlocking {
        val work = stage()
        val review = requireNotNull(work.earlierRepair(source))
        work.saveDraft(
            target.draft,
            obj("_evidence" to "$visitID\nclear\n\n", "action" to "New work"),
        )
        assertThrows(ServiceError::class.java) { work.adoptEarlierRepair(review) }
        val both = requireNotNull(work.earlierRepair(source))
        assertTrue(both.currentDraft)
        assertFalse(both.canMove)
        assertEquals("New work", work.drafts.obj(target.draft).str("action"))
        work.saveDraft(target.draft, null)
        work.saveDraft(source.draft, form.adding(obj("action" to "Changed work")))
        assertThrows(ServiceError::class.java) { work.adoptEarlierRepair(review) }
        val revised = requireNotNull(work.earlierRepair(source))
        work.restore()
        assertThrows(ServiceError::class.java) { work.adoptEarlierRepair(revised) }
        val signedIn = requireNotNull(work.earlierRepair(source))
        work.store(
            "/sessions/$visitID",
            visit.adding(
                obj("events" to JSONArray().put(obj("seq" to 1, "kind" to "note", "id" to uuid7())))
            ),
        )
        assertThrows(ServiceError::class.java) { work.adoptEarlierRepair(signedIn) }
        assertFalse(work.drafts.has(target.draft))
        assertEquals("Changed work", work.drafts.obj(source.draft).str("action"))
        assertTrue(work.queue.isEmpty())
    }

    @Test
    fun reopeningReassignmentGuidanceAndPendingEventsCannotMove() = runBlocking {
        val work = stage()
        val review = requireNotNull(work.earlierRepair(source))
        val other = uuid7()
        for (update in
            listOf(
                obj("asset_id" to other, "asset" to obj("id" to other)),
                obj("fix_record_ids" to JSONArray().put(uuid7())),
                obj("assigned_to" to "other"),
            )) {
            work.store(source.path, job.adding(update))
            assertThrows(ServiceError::class.java) { work.adoptEarlierRepair(review) }
            if (update.has("assigned_to")) assertNull(work.earlierRepair(source))
            else assertFalse(requireNotNull(work.earlierRepair(source)).canMove)
        }
        work.store(source.path, job)
        work.saveDraft(
            source.draft,
            form.adding(obj("proposal" to "Old recommendation", "accepted" to "yes")),
        )
        val retired = requireNotNull(work.earlierRepair(source))
        assertFalse(retired.canMove)
        assertFalse(retired.text.contains("Old recommendation"))
        assertFalse(retired.text.contains("CAP"))
        work.saveDraft(source.draft, form)
        work.enqueue(listOf(event(visitID, "note", obj("text" to "Check fan"))))
        assertFalse(requireNotNull(work.earlierRepair(source)).canMove)
        assertThrows(ServiceError::class.java) { work.adoptEarlierRepair(review) }
        assertEquals("Changed cap", work.drafts.obj(source.draft).str("action"))
        assertFalse(work.drafts.has(target.draft))
    }

    @Test
    fun legacyCountRequiresUnrepairedJob() {
        val legacy = json(form.toString()).apply { remove("_fixCount") }
        assertTrue(repairMatches(legacy, job))
        val first = uuid7()
        val repaired =
            job.adding(obj("fix_record_ids" to JSONArray().put(first), "fix_record_id" to first))
        assertFalse(repairMatches(legacy, repaired))
        assertTrue(repairMatches(form.adding(obj("_fixCount" to "1")), repaired))
        assertFalse(
            repairMatches(
                form.adding(obj("_fixCount" to "1")),
                repaired.adding(obj("fix_record_id" to uuid7())),
            )
        )
    }

    @Test
    fun repairLinksAndSymptomsDistinguishBothDrafts() = runBlocking {
        val work = stage()
        assertTrue(
            requireNotNull(work.draftChoices(java.time.ZoneOffset.UTC)[source.draft])
                .detail
                .contains("Earlier repair draft")
        )
        val initial = work.repairLinks(job)
        assertEquals(listOf(source), initial.earlier)
        assertEquals("Record repair", initial.title)
        work.saveDraft(
            target.draft,
            obj("_evidence" to "$visitID\nclear\n\n", "notes" to "Current"),
        )
        assertEquals("Resume repair draft", work.repairLinks(job).title)
        assertEquals(listOf(source), work.repairLinks(job).earlier)
        val details =
            visit.adding(
                obj(
                    "events" to
                        JSONArray()
                            .put(
                                obj("kind" to "symptom", "payload" to obj("text" to "Fan stopped"))
                            )
                )
            )
        val fields = mapOf("symptom" to "First symptom")
        assertEquals("Fan stopped", reportSymptom(job, details, fields).reference)
        assertTrue(reportSymptom(job, details, fields).editable)
        assertEquals(
            "",
            reportSymptom(job, details, mapOf("symptom" to "  Fan stopped ")).reference,
        )
        assertFalse(reportSymptom(job, details, emptyMap()).editable)
        assertEquals(
            "Use diagnosis symptom",
            reportSymptom(job, details, mapOf("symptom" to "")).hint,
        )
        assertTrue(
            reportSymptom(job, details.adding(obj("job_id" to "other")), fields).reference.isEmpty()
        )
    }
}
