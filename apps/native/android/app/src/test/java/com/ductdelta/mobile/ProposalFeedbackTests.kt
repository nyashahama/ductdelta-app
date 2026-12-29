package com.ductdelta.mobile

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class ProposalFeedbackTests {
    private val route = Route(Page.VISIT, "visit", "job")
    private val job =
        obj(
            "id" to "job",
            "status" to "in_progress",
            "assigned_to" to "tech",
            "version" to 3,
            "asset_id" to "unit",
            "asset" to obj("id" to "unit"),
            "session" to obj("id" to "visit", "job_id" to "job", "status" to "concluded"),
        )

    private fun proposal(action: String = "Replace motor") =
        json(
            """
        {"id":"visit","job_id":"job","status":"concluded","step_count":1,"events":[
          {"seq":1,"kind":"symptom","payload":{"text":"Fan stalled"}},
          {"id":"card","seq":2,"kind":"step_card","payload":{"step_number":1,"for_seq":1,
           "validation":{"evidence_reviewed":true,"unverified_claims":false,"escalation":false},
           "card":{"kind":"conclude","title":"Motor fault","instruction":"Review the motor",
             "citations":[{"source":"page","id":"page","claim":"Fan motor","verified":true}],
             "conclusion":{"cause":"Fan motor","action":"$action","confidence":0.8}}}}
        ]}
    """
        )

    @Test
    fun unsafeProposalBeforeAndAfterOfflineAcceptanceStopsEvenAfterDiscard() {
        for (accept in listOf(false, true)) {
            val api = ServiceStub()
            val work = api.restore()
            val visit = proposal()
            work.store("/jobs/job", job)
            work.store(route.path, visit)
            if (accept) work.queueDecision(route, job, visit, 2, true, emptyMap())
            val target = checkNotNull(proposalFeedback(work.displayVisit(visit)))
            val fields =
                mapOf(
                    target.reason to "unsafe_suggestion",
                    target.note to "Live terminals",
                    "why" to "Prior check",
                    "note" to "Keep",
                    "reason" to "My own finding",
                )
            val row = work.queueProposalFeedback(route, job, target, fields)
            val body = row.obj("body")
            val payload = body.obj("payload")
            assertEquals("/v1/sessions/visit/events", row.str("path"))
            assertEquals("feedback", body.str("kind"))
            assertEquals(1, payload.int("v"))
            assertEquals(2, payload.int("for_card_seq"))
            assertEquals("unsafe_suggestion", payload.str("reason"))
            assertEquals("Live terminals", payload.str("note"))
            assertEquals(false, payload.opt("request_alternative"))
            val kept = work.drafts.obj(route.draft)
            assertEquals(3, kept.length())
            for (key in listOf("why", "note", "reason")) assertEquals(fields[key], kept.str(key))
            assertTrue(
                runCatching { work.queueProposalFeedback(route, job, target, fields) }.isFailure
            )
            assertNull(proposalFeedback(work.displayVisit(visit)))
            assertNull(acceptedCause(work.displayVisit(visit)))
            work.discard("visit")
            assertTrue(api.restore().displayVisit(visit).rows("events").any(::safetyStop))
        }
    }

    @Test
    fun feedbackCannotMoveToAChangedProposalOrAssignment() {
        val work = ServiceStub().restore()
        val visit = proposal()
        val target = checkNotNull(proposalFeedback(visit))
        val fields = mapOf(target.reason to "other")
        work.store("/jobs/job", job)
        work.store(route.path, proposal("Different repair"))
        assertTrue(runCatching { work.queueProposalFeedback(route, job, target, fields) }.isFailure)
        work.store(route.path, visit)
        val reject =
            change(
                "visit",
                "/sessions/visit/conclusion",
                obj("event_id" to uuid7(), "card_seq" to 2, "decision" to "reject"),
            )
        work.enqueue(listOf(reject))
        assertNull(proposalFeedback(work.displayVisit(visit)))
        assertTrue(runCatching { work.queueProposalFeedback(route, job, target, fields) }.isFailure)
        work.discard("visit")
        work.store("/jobs/job", job.adding(obj("version" to 4, "assigned_to" to "other")))
        assertTrue(runCatching { work.queueProposalFeedback(route, job, target, fields) }.isFailure)
        assertTrue(work.queue.isEmpty())
    }

    @Test
    fun feedbackOnConfirmedCauseNeverRequestsAnotherStepOrDuplicatesPendingReport() {
        val work = ServiceStub().restore()
        val visit = proposal()
        val decision =
            obj("seq" to 3, "kind" to "conclusion_accepted", "payload" to obj("card_seq" to 2))
        val accepted = visit.adding(obj("events" to JSONArray(visit.rows("events")).put(decision)))
        work.store("/jobs/job", job)
        work.store(route.path, accepted)
        val target = checkNotNull(proposalFeedback(accepted))
        val fields = mapOf(target.reason to "other")
        val row = work.queueProposalFeedback(route, job, target, fields)
        assertEquals(false, row.obj("body").obj("payload").opt("request_alternative"))
        assertEquals("Fan motor", acceptedCause(work.displayVisit(accepted)))
        assertTrue(runCatching { work.queueProposalFeedback(route, job, target, fields) }.isFailure)
        work.queueProposalFeedback(route, job, target, mapOf(target.reason to "unsafe_suggestion"))
        assertNull(acceptedCause(work.displayVisit(accepted)))
    }
}
