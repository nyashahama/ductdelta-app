package com.ductdelta.mobile

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class VisitLogTests {
    @Test
    fun onlyTheMatchingSafetyReportCanDescribeTheStop() {
        val local =
            obj(
                "kind" to "local_safety_stop",
                "payload" to obj("validation" to obj("technician_stopped" to true)),
            )
        fun view(row: Record) = obj("id" to "v", "events" to JSONArray(listOf(row)))
        val change = event("v", "feedback", obj("for_card_seq" to 2, "reason" to "unsafe_suggestion"))
        val waiting = change.obj("body").adding(obj("pending" to true))
        val other = event("elsewhere", "skip", obj("for_card_seq" to 2, "reason" to "unsafe"))
        val normal = event("v", "note", obj("text" to "unsafe_suggestion"))
        val noise =
            listOf(
                other,
                normal,
                change.adding(obj("resource_id" to "another")),
                other.adding(obj("resource_id" to "v")),
            )
        val held = "This phone kept the stop. Delivery is unconfirmed."
        assertEquals(held, VisitDelivery(view(local), noise).safety)
        assertEquals(held, VisitDelivery(view(waiting), emptyList()).safety)
        val sent = change.adding(obj("awaiting_confirmation" to true))
        val cases =
            listOf(
                Triple(change, "Waiting to send", "Safety report waiting to send."),
                Triple(sent, "Awaiting confirmation", "Safety report awaiting confirmation."),
                Triple(
                    sent.adding(obj("error" to "Rejected")),
                    "Needs attention",
                    "Review the safety report in Sync.",
                ),
            )
        for ((queued, status, warning) in cases) {
            val delivery = VisitDelivery(view(local), noise + queued)
            assertEquals(status, delivery.status(waiting))
            assertEquals(warning, delivery.safety)
            assertNull(delivery.status(change.obj("body")))
        }
        assertEquals(
            "Safety report recorded on this visit.",
            VisitDelivery(view(change.obj("body")), noise).safety,
        )
    }

    @Test
    fun aSafetyHoldOnThePhoneIsNotAnotherServerEntryOrAPageBreak() {
        val note = obj("id" to "n", "kind" to "note", "seq" to 1)
        val hold =
            obj(
                "kind" to "local_safety_stop",
                "seq" to 2,
                "payload" to obj("validation" to obj("technician_stopped" to true)),
            )
        assertTrue(safetyStop(hold))
        val log = VisitLog(listOf(note, hold), limit = 1)
        assertEquals(listOf(0), log.indices)
        assertEquals(0, log.remaining)
        assertFalse(VisitStrings.safetyStop.contains("reported"))
        assertFalse(ReportStrings.safetyConcern.contains("reported"))
    }

    @Test
    fun logSeparatesReasonCodesFromTheTechniciansOwnWords() {
        val note = "AHU_2 is LOCKED.\nCall Jo before trying again."
        for ((kind, reason, label) in
            listOf(
                Triple("skip", "no_access", "Can’t reach it"),
                Triple("feedback", "inaccurate_citation", "Source does not say that"),
                Triple("abandoned", "idle_timeout", "Ended after 7 days without activity"),
            )) {
            val row = obj("kind" to kind, "payload" to obj("reason" to reason, "note" to note))
            val entry = VisitLogEntry(row, emptyMap())
            assertEquals(label, entry.text)
            assertEquals(note, entry.note)
        }
        val rejection = obj("kind" to "conclusion_rejected", "payload" to obj("reason" to note))
        assertEquals(note, VisitLogEntry(rejection, emptyMap()).text)
    }

    @Test
    fun visitLogUsesOnlySupportedContentForTheEvent() {
        val hidden =
            obj(
                "text" to "Provider diagnostic",
                "reason" to "secret",
                "note" to "Token",
                "key" to "file",
            )
        for (kind in
            listOf(
                "unknown",
                "error",
                "superseded_card",
                "step_card",
                "audio",
                "skip",
                "feedback",
            )) {
            val entry = VisitLogEntry(obj("kind" to kind, "payload" to hidden), emptyMap())
            assertTrue(entry.text.isEmpty())
            assertEquals(if (kind in listOf("skip", "feedback")) "Token" else "", entry.note)
        }
        val correction =
            hidden.adding(
                obj("replacement" to obj("quantity" to obj("value" to 54, "unit" to "V")))
            )
        assertEquals(
            "54 V",
            VisitLogEntry(obj("kind" to "correction", "payload" to correction), emptyMap()).text,
        )
    }

    @Test
    fun everyReasonPickerHasDistinctLabelsAndKeepsTheOriginalCodes() {
        for (codes in listOf(StepDraft.skips, StepDraft.reasons, ProposalFeedback.reasons)) {
            val labels = codes.map { VisitStrings.reason(it) }
            assertEquals(codes.size, labels.toSet().size)
            assertFalse(labels.contains(""))
        }
        val draft = StepDraft(6)
        val saved =
            unsentStepFields(
                mapOf(draft.skip to "no_tool", draft.rejection to "Check RTU_2"),
                null,
                null,
            )
        assertEquals(
            "Skip · Don’t have the tool\nReason for rejecting · Check RTU_2",
            saved.first().text,
        )
    }

    @Test
    fun readOnlyHeaderDistinguishesEndingADiagnosisFromClosingAVisit() {
        assertEquals("Diagnosis active · Read only", visitRecordLabel("active"))
        assertEquals("Diagnosis ended · Read only", visitRecordLabel("abandoned"))
        assertEquals("Diagnosis concluded · Read only", visitRecordLabel("concluded"))
        assertEquals("Visit closed · Read only", visitRecordLabel("closed"))
        assertEquals("Read only", visitRecordLabel("unknown"))
        assertEquals(
            "Latest synced evidence · Read only",
            visitRecordLabel("active", evidence = true),
        )
    }

    @Test
    fun anActiveLogMayNameTheLinkedUnitButNeverFillAnEndedSnapshot() {
        val visit = obj("id" to "v", "job_id" to "j", "status" to "active")
        val job =
            obj(
                "id" to "j",
                "status" to "in_progress",
                "session" to visit,
                "asset_id" to "now",
                "assigned_to" to "tech",
                "asset" to obj("id" to "now", "model_text" to "AR-48", "serial" to "A1452"),
            )
        val missing = "Original equipment details unavailable."
        assertEquals("Current unit · AR-48 · A1452", LogEquipment(visit, job, "tech").label)
        assertEquals(missing, LogEquipment(visit, job, "other").label)
        assertEquals(
            missing,
            LogEquipment(visit.adding(obj("status" to "abandoned")), job, "tech").label,
        )
        assertEquals(
            missing,
            LogEquipment(visit.adding(obj("status" to "closed")), job, "tech").label,
        )
        assertEquals(missing, LogEquipment(visit.adding(obj("id" to "old")), job, "tech").label)
        assertEquals(
            missing,
            LogEquipment(visit, job.adding(obj("asset_id" to "new")), "tech").label,
        )
        val original = obj("id" to "older", "model_text" to "B7", "serial" to "XY-4")
        val ended = visit.adding(obj("equipment_at_start" to original, "status" to "abandoned"))
        val past = LogEquipment(ended, job, "tech")
        assertEquals("At diagnosis · B7 · XY-4", past.label)
        assertTrue(past.changed)
        assertFalse(LogEquipment(ended, job.adding(obj("id" to "elsewhere")), "tech").changed)
    }

    @Test
    fun olderEntriesAppendWithoutCountingTranscriptsOrRenumberingPhotos() {
        val events =
            mutableListOf(
                obj("id" to "a", "seq" to 1, "kind" to "photo"),
                obj("seq" to 2, "kind" to "audio"),
                obj(
                    "seq" to 3,
                    "kind" to "transcript",
                    "payload" to obj("audio_seq" to 2, "text" to "Fan noisy"),
                ),
            )
        for (seq in 4..26) events.add(obj("seq" to seq, "kind" to "note"))
        events.add(obj("id" to "b", "seq" to 27, "kind" to "photo"))
        val recent = VisitLog(events)
        assertEquals((26 downTo 15).toList(), recent.indices)
        assertEquals(14, recent.remaining)
        assertEquals(
            "Visit photo 2 of 2",
            photoGallery("visit", events, events[recent.indices.first()], 1, emptyList())?.label,
        )
        val more = VisitLog(events, 24)
        assertEquals(recent.indices, more.indices.take(12))
        assertEquals(2, more.remaining)
        val all = VisitLog(events, 36)
        assertEquals(events.indices.reversed().filter { it != 2 }, all.indices)
        assertEquals(0, all.remaining)
        assertEquals("Fan noisy", all.transcripts[2])
    }

    @Test
    fun shortVisitKeepsIssuePhotosAndLateTranscript() {
        val issue =
            obj(
                "id" to "s",
                "kind" to "symptom",
                "payload" to obj("photo_keys" to JSONArray(listOf("a", "b"))),
            )
        val events = listOf(issue, obj("seq" to 2, "kind" to "step_card"))
        assertEquals(listOf(1, 0), VisitLog(events).indices)
        assertEquals(
            "Issue photo 1 of 2",
            photoGallery("visit", events, issue, 1, emptyList())?.label,
        )
        val audio =
            listOf(
                obj("seq" to 3, "kind" to "audio"),
                obj("kind" to "transcript", "payload" to obj("audio_seq" to 3, "text" to "First")),
                obj(
                    "kind" to "transcript",
                    "payload" to obj("audio_seq" to 3, "text" to "Duplicate"),
                ),
            )
        val log = VisitLog(events + audio, 1)
        assertEquals(listOf(2), log.indices)
        assertEquals("First", log.transcripts[3])
    }

    @Test
    fun pageBoundaryKeepsAnAdjacentCheckAndCorrectedAnswerTogether() {
        val events =
            listOf(
                obj("kind" to "symptom", "seq" to 1),
                obj("kind" to "step_card", "seq" to 2),
                obj("kind" to "answer", "seq" to 3, "payload" to obj("for_card_seq" to 2)),
                obj("kind" to "correction", "seq" to 4, "payload" to obj("corrects_seq" to 3)),
            )
        val log = VisitLog(events, 1)
        assertEquals(listOf(3, 2, 1), log.indices)
        assertEquals(1, log.remaining)
    }

    @Test
    fun symptomPreviewKeepsWholeCodePointsAndCompactsParagraphs() {
        val prefix = "x".repeat(94) + "🧰"
        assertEquals(prefix + "!", visitSymptomPreview(prefix + "!"))
        assertEquals(prefix + "…", visitSymptomPreview(prefix + "!!"))
        assertEquals("Warm lobby", visitSymptomPreview("Warm\n\n  lobby"))
    }
}
