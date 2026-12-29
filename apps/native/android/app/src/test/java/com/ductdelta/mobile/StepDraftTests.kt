package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class StepDraftTests {
    @Test
    fun concernPickerRestoresOnlyThisStepAndShowsWhatWillBeSent() {
        val draft = StepDraft(4)
        assertEquals(StepAction.SKIP, draft.firstAction(older))
        val fields = older + mapOf(draft.feedback to "already_checked", draft.details to "PANEL_A")
        assertEquals(StepAction.FEEDBACK, draft.firstAction(fields))
        assertEquals(draft.feedback, StepAction.FEEDBACK.field(draft))
        assertEquals(draft.skip, StepAction.SKIP.field(draft))
        val sent = draft.report(StepAction.FEEDBACK.kind, visit(4), fields)!!
        assertEquals("PANEL_A", sent.note)
        assertEquals("already_checked", sent.reason)
        assertEquals("Request another check", StepAction.FEEDBACK.button(sent))
        assertFalse(sent.stopsChecks)
        assertNull(draft.report(StepAction.SKIP.kind, visit(4), fields))
    }

    @Test
    fun savedSafetyConcernAppearsFirstAndNamesTheStop() {
        val draft = StepDraft(4)
        val skip = mapOf(draft.skip to "unsafe", draft.feedback to "already_checked")
        val feedback = mapOf(draft.skip to "no_tool", draft.feedback to "unsafe_suggestion")
        for ((fields, action, title) in
            listOf(
                Triple(skip, StepAction.SKIP, "Stop and skip unsafe check"),
                Triple(feedback, StepAction.FEEDBACK, "Stop and report safety concern"),
            )) {
            assertEquals(action, draft.firstAction(fields))
            val report = draft.report(action.kind, visit(4), fields)!!
            assertTrue(report.stopsChecks)
            assertEquals(title, action.button(report))
            assertTrue(report.reason in action.reasons)
        }
    }

    private val older =
        mapOf(
            "skip" to "no_tool",
            "why" to "Unlinked",
            "feedback" to "other",
            "reason" to "Legacy",
            "skip-2" to "no_access",
            "why-2" to "Roof",
            "feedback-2" to "wrong_unit_type",
            "reason-2" to "Previous",
            "proposal-note-4" to "Suggestion",
            "proposal-reason-4" to "other",
            "note" to "Visit note",
        )

    @Test
    fun onlySubmittedFieldsAreRetiredFromTheMatchingCard() {
        for ((kind, reason) in listOf("skip" to "no_tool", "feedback" to "already_checked")) {
            val fields = older + mapOf("$kind-4" to reason, "why-4" to "Details")
            val row =
                event(
                    "visit",
                    kind,
                    obj("for_card_seq" to 4, "reason" to reason, "note" to "Details"),
                )
            assertEquals(older, remainingVisitFields(fields, row))
            assertEquals(
                fields,
                remainingVisitFields(
                    fields,
                    event("visit", "answer", obj("for_card_seq" to 4, "choice" to "Yes")),
                ),
            )
        }
        val reject =
            change(
                "visit",
                "/sessions/visit/conclusion",
                obj("decision" to "reject", "card_seq" to 4, "reason" to "My finding"),
            )
        assertEquals(older, remainingVisitFields(older + ("reason-4" to "My finding"), reject))
    }

    private val route = Route(Page.VISIT, "visit", "job")
    private val job =
        obj(
            "id" to "job",
            "assigned_to" to "tech",
            "version" to 1,
            "status" to "in_progress",
            "asset_id" to "unit",
            "asset" to obj("id" to "unit"),
            "session" to obj("id" to "visit", "job_id" to "job", "status" to "active"),
        )

    private fun visit(seq: Int, proposal: Boolean = false): Record {
        val ask =
            json("""{"kind":"ask","title":"Fan","instruction":"Check the fan","citations":[]}""")
        val cause =
            json(
                """
            {"kind":"conclude","title":"Fan","instruction":"Review the motor",
             "citations":[{"source":"page","id":"page","claim":"Motor","verified":true}],
             "conclusion":{"cause":"Motor","action":"Replace motor","confidence":0.8}}
        """
            )
        fun check(number: Int, card: Record) =
            obj(
                "seq" to number,
                "id" to "card-$number",
                "kind" to "step_card",
                "payload" to
                    obj(
                        "step_number" to number / 2,
                        "for_seq" to number - 1,
                        "card" to card,
                        "validation" to
                            obj(
                                "evidence_reviewed" to true,
                                "unverified_claims" to false,
                                "escalation" to false,
                            ),
                    ),
            )
        val events =
            org.json.JSONArray().put(obj("seq" to 1, "kind" to "symptom")).put(check(2, ask))
        if (seq == 4) {
            events.put(
                obj(
                    "seq" to 3,
                    "kind" to "answer",
                    "payload" to obj("for_card_seq" to 2, "text" to "No"),
                )
            )
            events.put(check(4, if (proposal) cause else ask))
        }
        return obj(
            "id" to "visit",
            "job_id" to "job",
            "status" to if (proposal) "concluded" else "active",
            "events" to events,
        )
    }

    @Test
    fun rejectionRequiresItsOwnReasonAndPreservesProposalFeedback() {
        val work = ServiceStub().restore()
        val next = visit(4, proposal = true)
        work.store("/jobs/job", job)
        work.store(route.path, next)
        val target = checkNotNull(proposalFeedback(next))
        assertTrue(runCatching { work.queueDecision(route, job, next, 4, false, older) }.isFailure)
        val fields = older + (StepDraft(4).rejection to "Observed loose connection")
        val prior = unsentStepFields(fields, currentCard(next), target)
        assertEquals(
            older.keys - setOf(target.reason, target.note, "note"),
            prior.flatMap { it.names }.toSet(),
        )
        val row = work.queueDecision(route, job, next, 4, false, fields)
        assertEquals("Observed loose connection", row.obj("body").str("reason"))
        assertEquals(older, draft(work))
    }

    private fun draft(work: Workspace) =
        work.drafts.obj(route.draft).run { keys().asSequence().associateWith { str(it) } }

    @Test
    fun oldAndLegacyReasonsAreReviewableButNeverSentOnANewCheck() {
        val service = ServiceStub()
        val work = service.restore()
        val next = visit(4)
        work.store("/jobs/job", job)
        work.store(route.path, next)
        work.saveDraft(route.draft, Record(older))
        val restored = service.restore()
        val fields = draft(restored).toMutableMap()
        val earlier = unsentStepFields(fields, currentCard(next), null)
        assertEquals(older.keys - "note", earlier.flatMap { it.names }.toSet())
        val step = StepDraft(4)
        assertNull(step.report("skip", next, fields))
        assertNull(step.report("feedback", next, fields))
        val stale = checkNotNull(StepDraft(2).report("skip", visit(2), fields))
        assertTrue(runCatching { restored.queueStepReport(route, job, stale, fields) }.isFailure)
        fields[step.feedback] = "already_checked"
        val shown = checkNotNull(step.report("feedback", next, fields))
        assertTrue(
            runCatching {
                    restored.queueStepReport(
                        route,
                        job,
                        shown,
                        fields + (step.details to "New details"),
                    )
                }
                .isFailure
        )
        restored.store("/jobs/job", job.adding(obj("assigned_to" to "other")))
        assertTrue(runCatching { restored.queueStepReport(route, job, shown, fields) }.isFailure)
        assertTrue(restored.queue.isEmpty())
        restored.store("/jobs/job", job)
        val payload = restored.queueStepReport(route, job, shown, fields).obj("body").obj("payload")
        assertEquals(4, payload.int("for_card_seq"))
        assertTrue(payload.flag("request_alternative"))
        assertFalse(payload.has("note"))
        assertEquals(older, draft(restored))
    }

    @Test
    fun safetyReportStopsGuidanceThroughRestartAndDiscard() {
        for ((kind, reason) in listOf("skip" to "unsafe", "feedback" to "unsafe_suggestion")) {
            val service = ServiceStub()
            val work = service.restore()
            val check = visit(4)
            work.store("/jobs/job", job)
            work.store(route.path, check)
            val fields = older + mapOf("$kind-4" to reason, "why-4" to "  Risk  ")
            val report = checkNotNull(StepDraft(4).report(kind, check, fields))
            val row = work.queueStepReport(route, job, report, fields)
            val payload = row.obj("body").obj("payload")
            assertEquals("Risk", payload.str("note"))
            if (kind == "feedback") assertEquals(false, payload.opt("request_alternative"))
            assertNull(currentCard(work.displayVisit(check)))
            assertTrue(runCatching { work.queueStepReport(route, job, report, fields) }.isFailure)
            work.discard("visit")
            val restored = service.restore()
            assertNull(currentCard(restored.displayVisit(check)))
            assertEquals(older, draft(restored))
        }
    }
}
