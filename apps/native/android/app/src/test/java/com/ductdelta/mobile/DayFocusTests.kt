package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class DayFocusTests {
    private fun job(id: String, status: String = "active") =
        obj(
            "id" to id,
            "version" to 2,
            "assigned_to" to "tech",
            "status" to "in_progress",
            "asset_id" to "unit",
            "session" to obj("id" to "visit-$id", "job_id" to id, "status" to status),
        )

    @Test
    fun dayOrderAndCurrentSelectionUseTheLoadedAssignment() {
        val first = job("one")
        val second = job("two", "concluded")
        val rows = listOf(job("team").put("assigned_to", "other"), first, second)
        assertEquals("one", chooseDayJob(rows, "tech", emptyList())?.id)
        assertEquals(
            "visit-two",
            chooseDayJob(rows, "tech", emptyList(), "two")?.obj("session")?.id,
        )
        assertEquals("one", chooseDayJob(rows, "tech", emptyList(), "gone")?.id)
        val reassigned = second.adding(obj("version" to 3, "assigned_to" to "other"))
        assertEquals("one", chooseDayJob(rows + reassigned, "tech", emptyList(), "two")?.id)
        assertNull(chooseDayJob(listOf(reassigned, second), "tech", emptyList(), "two"))
        assertNull(
            chooseDayJob(
                listOf(second, second.adding(obj("assigned_to" to "other"))),
                "tech",
                emptyList(),
            )
        )
        assertNull(chooseDayJob(rows, "lead", emptyList()))
    }

    @Test
    fun onlyMatchingUnfinishedDiagnosesCanBeSelected() {
        val row = job("one")
        val visit = row.obj("session")
        val details = obj("asset" to obj("id" to "unit"), "session" to visit)
        val nested =
            job("one").apply {
                remove("session")
                put("details", details)
            }
        assertEquals(
            visit.id,
            chooseDayJob(listOf(nested), "tech", emptyList())?.obj("session")?.id,
        )
        for (invalid in
            listOf(
                job("one", "closed"),
                job("one", "abandoned"),
                job("one").put("status", "open"),
                job("one").put("status", "closed"),
                job("one").put("session", obj()),
                job("one").put("session", visit.adding(obj("job_id" to "other"))),
                job("one")
                    .put("session", visit.adding(obj("equipment_at_start" to obj("id" to "old")))),
                nested.adding(
                    obj(
                        "assigned_to" to "other",
                        "details" to details.adding(obj("assigned_to" to "tech")),
                    )
                ),
            )) {
            assertNull(chooseDayJob(listOf(invalid), "tech", emptyList(), "one"))
        }
    }

    @Test
    fun overlappingPagesKeepProgressOnlyForTheSameDiagnosis() {
        val row = job("one")
        val visit = row.obj("session")
        val ahead = row.adding(obj("session" to visit.adding(obj("step_count" to 4))))
        val replaced =
            row.adding(
                obj("session" to visit.adding(obj("id" to "replacement", "step_count" to 1)))
            )
        assertEquals(
            4,
            chooseDayJob(listOf(ahead, row), "tech", emptyList())?.obj("session")?.int("step_count"),
        )
        assertEquals(0, row.obj("session").int("step_count"))
        assertNull(chooseDayJob(listOf(ahead, replaced), "tech", emptyList()))
        val current =
            chooseDayJob(listOf(ahead, replaced.put("version", 3)), "tech", emptyList(), "one")
        assertEquals("replacement", current?.obj("session")?.id)
        assertEquals(1, current?.obj("session")?.int("step_count"))
    }

    @Test
    fun conflictsSkipOnlyThatVisitAndQueuedDecisionsStillAllowProgress() {
        val one = job("one")
        val two = job("two")
        val decision = event("visit-one", "answer", obj("text" to "Yes"))
        assertEquals("one", chooseDayJob(listOf(one, two), "tech", listOf(decision))?.id)
        for (change in
            listOf(
                change("one", "/jobs/one", obj(), method = "PATCH"),
                change("visit-one", "/sessions/visit-one/close", obj()),
                change("visit-one", "/sessions/visit-one/abandon", obj()),
                decision.adding(obj("error" to obj("status" to 409))),
            )) {
            assertEquals("two", chooseDayJob(listOf(one, two), "tech", listOf(change), "one")?.id)
        }
        assertNull(
            chooseDayJob(
                listOf(one.put("pending", true), two.put("refused", true)),
                "tech",
                emptyList(),
            )
        )
    }
}
