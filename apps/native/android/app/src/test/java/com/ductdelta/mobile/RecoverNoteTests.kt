package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RecoverNoteTests {
    private val job = uuid7()
    private val unit = uuid7()
    private val visit = uuid7()
    private val key = "earlier:" + uuid7()
    private val temp =
        UnitSpec(
            json(
                """{"label":"°C","dimension":"temperature","normal":[-50,150],"hard":[-273,500]}"""
            )
        )
    private val specs = mapOf("degC" to temp, "degF" to temp)
    private val assigned =
        obj("id" to job, "assigned_to" to "tech", "status" to "open", "version" to 3)
    private val linked = assigned.adding(obj("asset_id" to unit, "asset" to obj("id" to unit)))
    private val summary =
        obj("id" to visit, "job_id" to job, "status" to "active", "step_count" to 1)
    private val expected = obj("unit" to "degF", "value" to 68, "tolerance" to 2)
    private val session: Record
        get() {
            val card =
                obj(
                    "kind" to "test",
                    "title" to "Supply",
                    "instruction" to "Check",
                    "expected" to expected,
                    "citations" to
                        JSONArray()
                            .put(
                                obj(
                                    "verified" to true,
                                    "source" to "page",
                                    "id" to "page",
                                    "claim" to "Supply",
                                )
                            ),
                )
            val step =
                obj(
                    "for_seq" to 1,
                    "step_number" to 1,
                    "card" to card,
                    "validation" to
                        obj(
                            "evidence_reviewed" to true,
                            "unverified_claims" to false,
                            "escalation" to false,
                        ),
                )
            return summary.adding(
                obj(
                    "events" to
                        JSONArray()
                            .put(obj("kind" to "symptom", "seq" to 1, "id" to "one"))
                            .put(
                                obj(
                                    "kind" to "step_card",
                                    "seq" to 2,
                                    "id" to "two",
                                    "payload" to step,
                                )
                            )
                )
            )
        }

    private val reading =
        obj(
            "cardSeq" to 2,
            "text" to "20.00",
            "unit" to "degC",
            "expected" to expected,
            "stepNumber" to 1,
            "cardTitle" to "Supply",
            "savedAt" to "2026-01-02T10:30:00Z",
        )
    private val repair =
        json(
            """{"assetId":"$unit","proposal":null,"after":null,"evidence":null,
        "form":{"symptom":"Noise","root_cause":"Motor","action":"Changed","notes":"Keep  spaces",
        "service_result":"restored","verification":"Running","otherVerification":"No power",
        "parts":[{"part_number":"X1","description":"Seal","quantity":"1."}],
        "unitRefrigerant":null,"refrigerant":[{"refrigerant":"R32","charged":"2.","recovered":"0"}],
        "fault_codes":["A1"],"pendingCode":" b2, E-"}}"""
        )

    private fun archive(work: Workspace, name: String, data: Record) {
        work.saveDraft(key, obj("name" to name, "original" to data.toString()))
    }

    @Test
    fun repairIsAnEditableCopyWithoutSubmissionOrReplacement() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        service.request = { path, body ->
            assertNull(body)
            assertEquals("/jobs/$job", path)
            linked
        }
        archive(work, "repair:job:$job", repair)
        val copy = checkNotNull(work.recovery(key))
        val target = work.recoverNote(copy, specs)
        assertEquals(Route(Page.REPAIR, job, unit, 3), target)
        val restarted = service.restore()
        assertTrue(restarted.queue.isEmpty())
        assertEquals(2, restarted.drafts.length())
        val fields = restarted.drafts.obj(target.draft)
        assertEquals("Keep  spaces", fields.str("notes"))
        assertEquals("1.", fields.str("qty0"))
        assertEquals("2.", fields.str("charged0"))
        assertEquals("A1", fields.str("codes"))
        assertEquals(" b2, E-", fields.str("pendingCode"))
        assertTrue(
            RepairSections()
                .open(
                    RepairSection.CODES,
                    fields.keys().asSequence().associateWith { fields.str(it) },
                )
        )
        assertEquals("Running", fields.str("restored"))
        assertEquals("No power", fields.str("unverified"))
        for (name in listOf("id", "after", "confirmAfter", "accepted", "proposal")) assertFalse(
            fields.has(name)
        )
        work.saveDraft(target.draft, obj("notes" to "Newer"))
        assertTrue(runCatching { work.recoverNote(copy, specs) }.isFailure)
        assertEquals("Newer", work.drafts.obj(target.draft).str("notes"))
    }

    @Test
    fun changedAssignmentUnitReopenedJobOrNewSessionCannotInheritJobNotes() = runBlocking {
        for (change in
            listOf(
                obj("assigned_to" to "other"),
                obj("asset_id" to uuid7()),
                obj("fix_record_ids" to JSONArray().put(uuid7())),
                obj("session" to summary),
                obj("status" to "closed"),
            )) {
            val service = ServiceStub()
            val work = service.restore()
            service.request = { _, _ -> linked.adding(change) }
            archive(work, "repair:job:$job", repair)
            val copy = checkNotNull(work.recovery(key))
            assertTrue(runCatching { work.recoverNote(copy, specs) }.isFailure)
            assertEquals(1, work.drafts.length())
        }
    }

    @Test
    fun exactSessionAndCardOnlyNoAcceptanceOrReadingSubmission() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        service.request = { path, _ ->
            if (path == "/sessions/$visit") session else linked.adding(obj("session" to summary))
        }
        archive(work, "reading:2:$visit", reading)
        val target = work.recoverNote(checkNotNull(work.recovery(key)), specs)
        assertEquals(Route(Page.READING, visit, job, 2), target)
        assertEquals("20.00", work.drafts.obj(target.draft).str("reading"))
        assertEquals("degC", work.drafts.obj(target.draft).str("unit"))
        archive(work, "repair:session:$visit", repair)
        val report = work.recoverNote(checkNotNull(work.recovery(key)), specs)
        assertEquals(Route(Page.REPAIR, job, unit, 3), report)
        assertFalse(work.drafts.obj(report.draft).has("accepted"))
        assertTrue(work.queue.isEmpty())
    }

    @Test
    fun changedStepSafetyHoldOrPendingCloseKeepsArchiveOnly() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        service.request = { path, _ ->
            if (path == "/sessions/$visit") session else linked.adding(obj("session" to summary))
        }
        for (change in
            listOf(
                obj("stepNumber" to 2),
                obj("unit" to "A"),
                obj("expected" to expected.adding(obj("value" to 70))),
            )) {
            archive(work, "reading:2:$visit", reading.adding(change))
            work.recovery(key)?.let {
                assertTrue(runCatching { work.recoverNote(it, specs) }.isFailure)
            }
        }
        archive(work, visit, reading)
        val copy = checkNotNull(work.recovery(key))
        work.enqueue(listOf(change(visit, "/sessions/$visit/close", obj())))
        assertTrue(runCatching { work.recoverNote(copy, specs) }.isFailure)
        work.discard(visit)
        work.enqueue(listOf(event(visit, "skip", obj("reason" to "unsafe"))))
        work.discard(visit)
        assertTrue(runCatching { work.recoverNote(copy, specs) }.isFailure)
        assertEquals(1, work.drafts.length())
    }

    @Test
    fun verifiedSiteAndExactReviewedArchiveRequired() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val site = uuid7()
        service.request = { path, _ ->
            if (path == "/sites/$site") obj("id" to site, "name" to "Current", "version" to 2)
            else assigned
        }
        archive(
            work,
            "site:$job",
            obj("kind" to "existing", "name" to "Prior", "id" to site, "version" to 1),
        )
        val copy = checkNotNull(work.recovery(key))
        val target = work.recoverNote(copy, specs)
        assertEquals(Route(Page.IDENTIFY, job, "", 3), target)
        assertEquals("Current", work.drafts.obj(target.draft).str("selectedSite"))
        work.saveDraft(target.draft, null)
        archive(
            work,
            "site:$job",
            obj("kind" to "new", "name" to "Different", "address" to JSONObject.NULL),
        )
        assertTrue(runCatching { work.recoverNote(copy, specs) }.isFailure)
        val other = service.restore("other")
        other.saveDraft(key, work.drafts.obj(key))
        val latest = checkNotNull(work.recovery(key))
        service.request = { _, _ -> assigned.adding(obj("assigned_to" to "other")) }
        assertTrue(runCatching { other.recoverNote(latest, specs) }.isFailure)
        assertEquals(1, other.drafts.length())
    }

    @Test
    fun evidenceIsRecheckedBeforeRestoringFollowUpAndServiceDecision() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val answer = obj("for_card_seq" to 2, "quantity" to obj("value" to 19, "unit" to "degC"))
        val events =
            session
                .getJSONArray("events")
                .put(obj("kind" to "reading", "id" to "three", "seq" to 3, "payload" to answer))
        service.request = { path, _ ->
            if (path == "/sessions/$visit") session.adding(obj("events" to events))
            else linked.adding(obj("session" to summary))
        }
        archive(
            work,
            "repair:session:$visit",
            repair.adding(obj("after" to 21, "evidence" to """[2,19,"degC"]""")),
        )
        val copy = checkNotNull(work.recovery(key))
        val target = work.recoverNote(copy, specs)
        val fields = work.drafts.obj(target.draft)
        assertEquals("21", fields.str("after"))
        assertEquals("restored", fields.str("result"))
        assertFalse(fields.has("confirmAfter"))
        work.saveDraft(target.draft, null)
        val replacement = answer.adding(obj("quantity" to obj("value" to 20, "unit" to "degC")))
        events.put(
            obj(
                "kind" to "correction",
                "id" to "four",
                "seq" to 4,
                "payload" to obj("corrects_seq" to 3, "replacement" to replacement),
            )
        )
        work.recoverNote(copy, specs)
        val updated = work.drafts.obj(target.draft)
        assertFalse(updated.has("after"))
        assertFalse(updated.has("result"))
        assertEquals("Keep  spaces", updated.str("notes"))
        assertEquals("Running", updated.str("restored"))
    }

    @Test
    fun invalidOrUnreviewedDataCannotOfferRecovery() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val form = repair.obj("form")
        for (bad in
            listOf(
                obj("proposal" to 2),
                obj("id" to uuid7()),
                obj("kind" to "job"),
                obj("fixCount" to false),
                obj("form" to form.adding(obj("parts" to JSONArray().put(JSONObject.NULL)))),
                obj("form" to form.adding(obj("service_result" to "unknown"))),
            )) {
            archive(work, "repair:session:$visit", repair.adding(bad))
            assertNull(work.recovery(key))
        }
        archive(work, "reading:3:$visit", reading)
        assertNull(work.recovery(key))
        archive(work, "site:$job", obj("kind" to "existing", "id" to "../other", "name" to "Site"))
        assertNull(work.recovery(key))
        archive(
            work,
            "site:$job",
            obj("kind" to "new", "name" to "Depot", "address" to JSONObject.NULL),
        )
        val snapshot = checkNotNull(work.recovery(key))
        service.request = { _, _ ->
            work.saveDraft(key, null)
            assigned
        }
        assertTrue(runCatching { work.recoverNote(snapshot, specs) }.isFailure)
        assertEquals(0, work.drafts.length())
        archive(
            work,
            "site:$job",
            obj("kind" to "new", "name" to "Depot", "address" to JSONObject.NULL),
        )
        service.request = { _, _ -> assigned.adding(obj("version" to 1)) }
        val route = work.recoverNote(checkNotNull(work.recovery(key)), specs)
        assertEquals(job, work.drafts.obj(route.draft).str("_jobSite"))
    }
}
