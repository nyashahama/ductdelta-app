package com.ductdelta.mobile

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class VisitLogTests {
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
