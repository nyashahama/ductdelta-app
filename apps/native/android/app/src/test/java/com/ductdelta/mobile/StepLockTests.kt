package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class StepLockTests {
    private val summary =
        obj("id" to "visit", "job_id" to "job", "status" to "active", "step_count" to 1)
    private val job =
        obj(
            "id" to "job",
            "version" to 1,
            "asset_id" to "unit",
            "asset" to obj("id" to "unit"),
            "assigned_to" to "tech",
            "status" to "in_progress",
            "session" to summary,
        )

    private fun visit(count: Int): Record {
        val card =
            json(
                """{"kind":"test","title":"Temperature","instruction":"Read the display",
            "expected":{"value":20,"unit":"degC"},"citations":[{"source":"page","id":"page","claim":"Example","verified":true}]}"""
            )
        val validation =
            obj("evidence_reviewed" to true, "unverified_claims" to false, "escalation" to false)
        val events =
            JSONArray()
                .put(
                    obj(
                        "id" to "issue",
                        "seq" to 1,
                        "kind" to "symptom",
                        "payload" to obj("text" to "Rattle"),
                    )
                )
        for (step in 1..count) {
            if (step > 1)
                events.put(
                    obj(
                        "id" to "skip-$step",
                        "seq" to step * 2 - 1,
                        "kind" to "skip",
                        "payload" to obj("reason" to "other", "for_card_seq" to step * 2 - 2),
                    )
                )
            val payload =
                obj(
                    "step_number" to step,
                    "for_seq" to step * 2 - 1,
                    "card" to card,
                    "validation" to validation,
                )
            events.put(
                obj(
                    "id" to "check-$step",
                    "seq" to step * 2,
                    "kind" to "step_card",
                    "payload" to payload,
                )
            )
        }
        return summary.adding(obj("step_count" to count, "events" to events))
    }

    private inner class Screen(page: Page) {
        val api = ServiceStub()
        val work = api.restore()
        val route = Route(page, "visit", "job", if (page == Page.READING) 2 else 0)
        var record = obj()
        var currentWork = obj()

        suspend fun load() {
            record =
                work.loadVisit(route, { record }) { order, shown ->
                    currentWork = order
                    record = shown
                }
        }

        suspend fun open() {
            api.request = { path, _ -> if (path == "/jobs/job") job else visit(1) }
            load()
            assertEquals(2, currentCard(record)?.int("seq"))
            assertTrue(visitWritable(currentWork, record, "tech", emptyList()))
        }
    }

    @Test
    fun newSummaryLocksCheckBeforeFailedReadAndRetryRestoresOnlyLatestCheck() = runBlocking {
        for (page in listOf(Page.VISIT, Page.READING)) {
            val screen = Screen(page)
            screen.open()
            val advanced = job.adding(obj("session" to summary.adding(obj("step_count" to 2))))
            screen.api.request = { path, _ ->
                if (path == "/jobs/job") advanced
                else {
                    assertEquals("/sessions/visit", path)
                    assertTrue(missingStep(screen.record))
                    if (page == Page.VISIT) throw ServiceError(409, "Conflict")
                    obj("id" to "wrong-visit", "job_id" to "job")
                }
            }
            try {
                screen.load()
                fail("Expected a failed refresh")
            } catch (issue: ServiceError) {
                if (page == Page.VISIT) assertEquals(409, issue.status)
            }
            assertTrue(missingStep(screen.record))
            assertNull(currentCard(screen.work.displayVisit(screen.record)))
            assertEquals(2, screen.record.rows("events").size)
            screen.api.request = { path, _ -> if (path == "/jobs/job") advanced else visit(2) }
            screen.load()
            assertFalse(missingStep(screen.record))
            assertEquals(4, currentCard(screen.record)?.int("seq"))
        }
    }

    @Test
    fun failedRefreshCannotKeepAnOldAssignmentWritable() = runBlocking {
        for (changed in
            listOf(
                job.adding(obj("status" to "closed")),
                job.adding(obj("assigned_to" to "other")),
                job.adding(obj("session" to summary.adding(obj("status" to "closed")))),
                job.adding(
                    obj("session" to summary.adding(obj("id" to "other", "step_count" to 5)))
                ),
                job.adding(obj("session" to obj())),
                job.adding(obj("id" to "wrong-job")),
            )) {
            val screen = Screen(Page.VISIT)
            screen.open()
            screen.api.request = { path, _ ->
                if (path == "/jobs/job") changed else throw ServiceError(409, "Conflict")
            }
            try {
                screen.load()
                fail("Expected a failed refresh")
            } catch (_: ServiceError) {}
            assertFalse(visitWritable(screen.currentWork, screen.record, "tech", emptyList()))
            assertTrue(screen.record.int("step_count") < 5)
        }
    }

    @Test
    fun saveRechecksTheActiveStepBeforeConsumingDigits() = runBlocking {
        val units = json(java.io.File("../../shared/units.json").readText())
        val specs = units.keys().asSequence().associateWith { UnitSpec(units.obj(it)) }
        val screen = Screen(Page.READING)
        screen.open()
        val work = screen.work
        val shown = StepEntry(screen.route, work.epoch, screen.record, 2)
        val input = StepEntry.Reading("20.00", "degC", false)
        val values = mapOf("unit" to "degC", "reading" to "20.00")
        val visit = Route(Page.VISIT, "visit", "job")
        fun response(fields: Map<String, String> = values): Record? {
            val current = work.currentDecision(visit, screen.currentWork)
            return shown.response(input, current.visit, fields, specs)
        }
        val payload = response()!!.obj("body").obj("payload")
        assertEquals(2, payload.int("for_card_seq"))
        assertEquals("degC", payload.obj("quantity").str("unit"))
        assertEquals(20, payload.obj("quantity").int("value"))
        assertNull(response(values + ("reading" to "20.01")))
        assertNull(response(values + ("unit" to "degF")))
        val ended = job.adding(obj("session" to summary.adding(obj("status" to "concluded"))))
        work.store("/jobs/job", ended)
        assertThrows(ServiceError::class.java) { response() }
        assertTrue(visitWritable(ended, visit(2), "tech", emptyList()))
        work.store("/jobs/job", job.adding(obj("session" to summary.adding(obj("step_count" to 2)))))
        assertNull(response())
        work.store("/jobs/job", job)
        work.store(visit.path, visit(2))
        assertNull(response())
        work.store(visit.path, visit(1))
        work.rememberSafetyHold("visit", obj("technician_stopped" to true))
        assertNull(response())
        work.store("/jobs/job", job.adding(obj("version" to 2, "assigned_to" to "other")))
        assertThrows(ServiceError::class.java) { response() }
        assertTrue(work.queue.isEmpty())
    }

    @Test
    fun answerRequiresTheDisplayedCheckAndInput() {
        val current = visit(1)
        val step = current.rows("events").last()
        step.obj("payload").obj("card").apply {
            put("kind", "ask")
            remove("expected")
            put("choices", JSONArray(listOf("Yes", "No")))
        }
        val shown = StepEntry(Route(Page.VISIT, "visit", "job"), 1, current, 2)
        val fields = mapOf("answer-2" to "  Fan hums  ")
        fun send(input: StepEntry.Value) = shown.response(input, current, fields, emptyMap())
        val payload = send(StepEntry.Choice("No"))!!.obj("body").obj("payload")
        assertEquals("No", payload.str("choice"))
        assertFalse(payload.has("text"))
        assertNotNull(send(StepEntry.Text("Fan hums")))
        assertNull(send(StepEntry.Text("Fan runs")))
        assertNull(send(StepEntry.Choice("Unknown")))
        step.put("id", "other")
        assertNull(send(StepEntry.Choice("No")))
    }
}
