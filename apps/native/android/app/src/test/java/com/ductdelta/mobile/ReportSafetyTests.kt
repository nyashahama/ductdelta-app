package com.ductdelta.mobile

import kotlinx.coroutines.*
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class ReportSafetyTests {
    @Test
    fun correctedReadingPreservesBothChecksButRetiresUndo() {
        val draft =
            mapOf(
                "_evidence" to "original",
                "result" to "restored",
                "restored" to "Ran two cycles",
                "unverified" to "No power on arrival",
                "after" to "",
                "previousAfter" to "48.5",
                "notes" to "Filter dirty",
            )
        val reviewed = reviewRepair(draft, "corrected", false)
        assertNull(reviewed["result"])
        assertNull(reviewed["previousAfter"])
        for (key in listOf("restored", "unverified", "notes")) assertEquals(
            draft[key],
            reviewed[key],
        )
        assertEquals(reviewed, reviewRepair(reviewed, "corrected", false))
    }

    @Test
    fun safetyStopAfterCorrectionStillWithholdsDisputedSuggestion() {
        val draft =
            mapOf(
                "_evidence" to "original",
                "proposal" to "Fan motor",
                "accepted" to "yes",
                "root_cause" to "Fan motor",
                "action" to "Replace motor",
                "parts" to "1",
                "part0" to "M-1",
                "qty0" to "1",
                "notes" to "Fan stalled",
            )
        val corrected = reviewRepair(draft, "corrected", false)
        val stopped = reviewRepair(corrected, "held", true)
        for (key in
            listOf("root_cause", "action", "part0", "qty0", "accepted", "result")) assertNull(
            key,
            stopped[key],
        )
        assertEquals(draft["notes"], stopped["notes"])
        assertNotNull(stopped["_original"])
        assertEquals(corrected["_original"], stopped["_original"])
    }

    private val proposal =
        json(
            """
        {"id":"visit","job_id":"job","status":"concluded","step_count":1,"events":[
          {"seq":1,"kind":"symptom","payload":{"text":"Fan stalled"}},
          {"seq":2,"kind":"step_card","payload":{"step_number":1,"for_seq":1,
           "validation":{"evidence_reviewed":true,"unverified_claims":false,"escalation":false},
           "card":{"kind":"conclude","title":"Motor fault","instruction":"Review the motor",
             "citations":[{"source":"page","id":"page","claim":"Fan motor","verified":true}],
             "conclusion":{"cause":"Fan motor","action":"Replace motor","confidence":0.8}}}}
        ]}
    """
        )

    @Test
    fun mergingQueuedNotesCannotHideAGapOrReviveAnEarlierInstruction() {
        val note = event("visit", "note", obj("text" to "Keep this note"))
        val broken = proposal.adding(obj())
        val raw = broken.getJSONArray("events").put("missing")
        assertNull(currentCard(broken))
        for (queue in listOf(emptyList(), listOf(note))) {
            assertNull(currentCard(sessionView(broken, queue)))
        }
        raw.put(obj("seq" to 4, "kind" to "conclusion_accepted", "payload" to obj("card_seq" to 2)))
        assertNull(acceptedCause(broken))
        assertNull(acceptedCause(sessionView(broken, listOf(note))))
        raw.put(obj("seq" to 5, "kind" to "skip", "payload" to obj("reason" to "unsafe")))
        val merged = sessionView(broken, listOf(note))
        assertTrue(merged.rows("events").any(::safetyStop))
        assertEquals("Keep this note", merged.rows("events").last().obj("payload").str("text"))
        assertEquals(5, raw.length())
    }

    @Test
    fun reportOnlyComparesAnOrderedReadingAndItsLaterCorrection() {
        val spec = UnitSpec(json("""{"label":"°F","dimension":"temperature","normal":[0,130],"hard":[-459,2000]}"""))
        val events = proposal.adding(obj()).rows("events")
        val card = events[1].obj("payload").obj("card")
        card.put("kind", "test").remove("conclusion")
        card.put("expected", obj("unit" to "degF", "value" to 55))
        fun measurement(value: Int) =
            obj("for_card_seq" to 2, "quantity" to obj("unit" to "degF", "value" to value))
        val reading = obj("seq" to 4, "kind" to "reading", "payload" to measurement(72))
        val replacement = obj("corrects_seq" to 4, "replacement" to measurement(74))
        val correction = obj("seq" to 5, "kind" to "correction", "payload" to replacement)
        fun evidence(vararg tail: Record): Double? {
            val visit = proposal.adding(obj("events" to JSONArray(events + tail)))
            return repairReading(visit, mapOf("degF" to spec))?.before
        }
        assertEquals(72.0, evidence(reading))
        assertEquals(74.0, evidence(reading, correction))
        assertNull(evidence(correction.adding(obj("seq" to 3)), reading))
        assertNull(evidence(reading, correction.adding(obj("seq" to 4))))
        assertNull(evidence(reading, obj()))
    }

    @Test
    fun exhaustedSequenceKeepsPendingTextButCannotSupplyAnInstruction() {
        val full = proposal.adding(obj())
        full.getJSONArray("events").put(obj("seq" to Int.MAX_VALUE, "kind" to "note"))
        val note = event("visit", "note", obj("text" to "Retain observation"))
        val merged = sessionView(full, listOf(note))
        assertEquals(0, merged.rows("events").last().int("seq"))
        assertEquals("Retain observation", merged.rows("events").last().obj("payload").str("text"))
        assertNull(currentCard(merged))
    }

    @Test
    fun decisionHasToFollowTheCardAndAllTheEvidence() {
        for (seq in listOf(0, 1, 2, 2.5, "3")) {
            val row = obj("seq" to seq, "kind" to "conclusion_accepted", "payload" to obj("card_seq" to 2))
            val all = JSONArray(proposal.rows("events")).put(row)
            assertNull(acceptedCause(proposal.adding(obj("events" to all))))
        }
    }

    @Test
    fun onlyAnExplicitQueuedAcceptanceOfThisCardCanSupplyTheCause() {
        fun queued(seq: Int, decision: String) =
            change(
                "visit",
                "/sessions/visit/conclusion",
                obj("event_id" to uuid7(), "card_seq" to seq, "decision" to decision),
            )
        val accept = queued(2, "accept")
        assertNull(acceptedCause(proposal))
        assertEquals("Fan motor", acceptedCause(sessionView(proposal, listOf(accept))))
        assertNull(acceptedCause(sessionView(proposal, listOf(queued(1, "accept")))))
        assertNull(acceptedCause(sessionView(proposal, listOf(queued(2, "reject")))))
        val refused = accept.adding(obj("status" to 409, "error" to "Changed"))
        assertNull(acceptedCause(sessionView(proposal, listOf(refused))))
    }

    @Test
    fun feedbackOnlyWithdrawsAcceptanceForAnAlternativeOrSafetyStop() {
        val decision =
            obj("seq" to 3, "kind" to "conclusion_accepted", "payload" to obj("card_seq" to 2))
        val accepted =
            proposal.adding(obj("events" to JSONArray(proposal.rows("events")).put(decision)))
        fun feedback(reason: String, alternative: Boolean): Record {
            val payload =
                obj("for_card_seq" to 2, "reason" to reason, "request_alternative" to alternative)
            return sessionView(accepted, listOf(event("visit", "feedback", payload)))
        }
        assertEquals("Fan motor", acceptedCause(accepted))
        assertEquals("Fan motor", acceptedCause(feedback("other", false)))
        assertNull(acceptedCause(feedback("other", true)))
        assertNull(acceptedCause(feedback("unsafe_suggestion", false)))
    }

    @Test
    fun readOnlyVisitsCarryLocalSafetyHoldsWithoutUnsentAnswers() {
        val api = ServiceStub()
        val work = api.restore()
        val flag =
            event(
                "visit",
                "feedback",
                obj(
                    "for_card_seq" to 2,
                    "reason" to "unsafe_suggestion",
                    "request_alternative" to false,
                ),
            )
        work.enqueue(listOf(flag))
        work.discard("visit")
        val restored = api.restore()
        restored.enqueue(listOf(event("visit", "note", obj("text" to "Unsent observation"))))
        val held = restored.displayVisit(proposal, readOnly = true)
        assertNull(currentCard(held))
        assertTrue(held.rows("events").any(::safetyStop))
        assertFalse(held.rows("events").any { it.flag("pending") })
    }

    @Test
    fun changingFollowUpRetainsTextAndClearsOnlyDecisions() {
        val fields =
            mapOf(
                "result" to "restored",
                "after" to "22",
                "confirmAfter" to "22",
                "restored" to "Cycle tested",
                "unverified" to "Breaker locked",
            )
        assertEquals(fields, changedReading(fields, "22"))
        for (input in listOf("23", "")) {
            val next = changedReading(fields, input)
            assertFalse(next.containsKey("result"))
            assertFalse(next.containsKey("confirmAfter"))
            assertEquals("Cycle tested", next["restored"])
            assertEquals("Breaker locked", next["unverified"])
        }
    }

    @Test
    fun decisionOpensFromLocalEvidenceWhileTheSendContinues() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val job =
            obj(
                "id" to "job",
                "status" to "in_progress",
                "assigned_to" to "tech",
                "version" to 3,
                "asset_id" to "unit",
                "asset" to obj("id" to "unit"),
                "session" to proposal,
            )
        work.store("/jobs/job", job)
        work.store("/sessions/visit", proposal)
        val route = Route(Page.VISIT, "visit", "job")
        val row =
            work.queueDecision(route, job, proposal, 2, true, mapOf("note" to "Keep this note"))
        assertEquals("Keep this note", work.drafts.obj(route.draft).str("note"))
        assertTrue(
            runCatching { work.queueDecision(route, job, proposal, 2, true, emptyMap()) }.isFailure
        )
        // Hold the refusal until the repair is open, independent of scheduler load.
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val done = CompletableDeferred<Unit>()
        api.request = { path, _ ->
            assertEquals("/sync", path)
            started.complete(Unit)
            release.await()
            obj("results" to JSONArray().put(obj("id" to row.id, "status" to 409)))
        }
        withTimeout(2000) {
            work.sendDecision(this@runBlocking, 5) { done.complete(Unit) }
            started.await()
        }
        assertFalse(done.isCompleted)
        val decision = work.currentDecision(route, job)
        assertEquals("Fan motor", acceptedCause(decision.visit))
        assertFalse(decision.visit.has("action"))
        release.complete(Unit)
        withTimeout(2000) { done.await() }
        assertEquals(409, work.queue.first().int("status"))
        assertNull(acceptedCause(work.currentDecision(route, job).visit))
        val current = work.closeEvidence(decision.target, job)
        assertTrue(current.refused)
        assertNull(acceptedCause(current.visit))
        assertEquals(listOf(row.id), work.queue.map { it.id })
        work.store("/jobs/job", job.adding(obj("version" to 4, "assigned_to" to "other")))
        assertTrue(runCatching { work.closeEvidence(decision.target, job) }.isFailure)
        work.store("/jobs/job", job.adding(obj("assigned_to" to "other")))
        assertTrue(runCatching { work.currentDecision(route, job) }.isFailure)
    }
}
