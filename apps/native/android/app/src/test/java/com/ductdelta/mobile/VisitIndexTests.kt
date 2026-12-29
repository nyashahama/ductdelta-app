package com.ductdelta.mobile

import java.time.ZoneId
import org.junit.Assert.*
import org.junit.Test

class VisitIndexTests {
    val last = obj("id" to "last", "job_id" to "job", "status" to "abandoned", "step_count" to 1)
    val entry =
        obj(
            "id" to "last",
            "job_id" to "job",
            "ended_at" to "2026-11-01T06:30:10.900Z",
            "reason" to "wrong_asset",
        )

    @Test
    fun repeatedLocalTimeAndCurrentStepCount() {
        val first = entry.adding(obj("id" to "first", "ended_at" to "2026-11-01T05:30:10Z"))
        val mid =
            entry.adding(
                obj(
                    "id" to "mid",
                    "ended_at" to "2026-11-01T01:30:10.001-05:00",
                    "reason" to "escalated",
                )
            )
        val rows =
            listOf(
                first,
                mid,
                entry,
                entry.adding(obj("job_id" to "other", "id" to "other")),
                entry.adding(obj("id" to "../wrong")),
            )
        val zone = ZoneId.of("America/New_York")
        val index = visitIndex("job", rows, last, zone)
        val latest = requireNotNull(index.latest)
        assertEquals("last", latest.id)
        assertTrue(latest.detail.contains("1 step ·"))
        assertTrue(latest.detail.contains("Wrong unit"))
        assertTrue(latest.detail.contains("01:30:10"))
        assertTrue(latest.detail.contains("3 of 3"))
        assertEquals(listOf("mid", "first"), index.earlier.map { it.id })
        assertTrue(index.earlier[0].detail.contains("2 of 3"))
        assertTrue(index.earlier[0].detail.contains("Contacted a lead"))
        assertTrue(index.earlier[1].detail.contains("1 of 3"))
        val flagged = listOf(first, mid).map { it.adding(obj("safety_reported" to true)) }
        assertEquals(
            "mid",
            safetyLog(obj("id" to "job", "ended_diagnoses" to org.json.JSONArray(flagged)))?.id,
        )
    }

    @Test
    fun neverLabelAnActiveVisitAsEndedOrShowAServerIdentifier() {
        val unknown = entry.adding(obj("reason" to "unsafe_server_value", "ended_at" to "garbage"))
        val active = last.adding(obj("status" to "active"))
        val zone = ZoneId.of("UTC")
        val live = visitIndex("job", listOf(entry), active, zone)
        assertNull(live.latest)
        assertTrue(live.earlier.isEmpty())
        val old = visitIndex("job", listOf(unknown), obj(), zone)
        assertEquals("Diagnosis ended", old.earlier.single().detail)
        assertEquals(
            "Diagnosis ended · 0 steps",
            visitIndex("job", emptyList(), last.adding(obj("step_count" to 0)), zone).latest?.detail,
        )
        assertEquals(
            "Wrong unit · 1 Nov 2026 · 06:30",
            visitIndex("job", listOf(entry), obj(), zone).earlier.single().detail,
        )
    }
}
