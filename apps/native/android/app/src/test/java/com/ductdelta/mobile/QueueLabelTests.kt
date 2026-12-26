package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class QueueLabelTests {
    @Test
    fun identifySimilarChangesWithoutExposingTheAddressOrPrivateText() =
        kotlinx.coroutines.runBlocking {
            val work = ServiceStub().restore()
            val zone = java.time.ZoneId.of("America/Chicago")
            val job =
                obj(
                    "id" to "job",
                    "status" to "in_progress",
                    "assigned_to" to "tech",
                    "version" to 2,
                    "asset_id" to "unit",
                    "asset" to
                        obj(
                            "id" to "unit",
                            "site_name" to "Grove Bakery",
                            "serial" to "A14",
                            "site_address" to "Hidden",
                        ),
                    "session" to obj("id" to "v", "job_id" to "job", "status" to "active"),
                )
            work.store("/jobs/job", job)
            fun note(stamp: String): Record {
                val row = event("v", "note", obj("text" to "Private"))
                return row.adding(
                    obj("body" to row.obj("body").adding(obj("client_created_at" to stamp)))
                )
            }
            val first = note("2026-07-01T12:01:02Z")
            val second = note("2026-07-01T12:01:02Z")
            val later = note("2026-07-01T12:01:04Z")
            work.enqueue(listOf(first, second, later))
            val labels = work.queueLabels(zone)
            assertEquals("Grove Bakery · S/N A14", labels[first.id]?.assignment)
            assertEquals("Saved 1 Jul 2026 · 07:01:02 CDT · 1 of 2", labels[first.id]?.saved)
            assertEquals("Saved 1 Jul 2026 · 07:01:02 CDT · 2 of 2", labels[second.id]?.saved)
            assertEquals("Saved 1 Jul 2026 · 07:01:04 CDT", labels[later.id]?.saved)
            work.store("/jobs/job", job.adding(obj("assigned_to" to "other", "version" to 3)))
            assertEquals("", work.queueLabels(zone)[first.id]?.assignment)
            val duplicate =
                job.adding(
                    obj(
                        "id" to "different",
                        "session" to obj("id" to "v", "job_id" to "different", "status" to "active"),
                    )
                )
            work.store("/jobs/job", job.adding(obj("version" to 4)))
            work.store("/jobs/different", duplicate)
            assertEquals("", work.queueLabels(zone)[second.id]?.assignment)
        }

    @Test
    fun voiceLabelsRoundAtASecondAndSuppressImpossibleLengths() {
        assertEquals("Voice note · Under 1 s", voiceTitle(obj("duration_ms" to 670)))
        assertEquals(
            "Voice answer · 1:00",
            voiceTitle(obj("duration_ms" to 59500, "for_card_seq" to 2)),
        )
        assertEquals("Voice note · 2:00", voiceTitle(obj("duration_ms" to 120000)))
        for (invalid in
            listOf(
                obj(),
                obj("duration_ms" to 0),
                obj("duration_ms" to -1),
                obj("duration_ms" to 120001),
                obj("duration_ms" to "23000"),
            )) {
            assertEquals("Voice note", voiceTitle(invalid))
        }
    }
}
