package com.ductdelta.mobile

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class VisitCorrectionTests {
    @Test
    fun lastReadingMovesTheWholeQuantityBelowItsLabel() {
        for ((value, unit) in listOf("54.125" to "°F", "-0.00001" to "in. w.c.", "0" to "Ω")) {
            val caption = CorrectionStrings.lastReading(value, unit)
            assertEquals("Last reading · $value $unit", caption.inline)
            assertEquals("Last reading\n$value $unit", caption.stacked)
        }
    }

    @Test
    fun lastAnswerKeepsSeparatorsInTheTechniciansWords() {
        val caption = CorrectionStrings.lastAnswer("Low · stage 2")
        assertEquals("Last answer · Low · stage 2", caption.inline)
        assertEquals("Last answer\nLow · stage 2", caption.stacked)
    }

    private val first =
        obj(
            "kind" to "answer",
            "id" to "a",
            "seq" to 3,
            "payload" to obj("for_card_seq" to 2, "text" to "Running"),
        )
    private val second =
        obj(
            "kind" to "answer",
            "id" to "b",
            "seq" to 5,
            "payload" to obj("for_card_seq" to 4, "text" to "Stopped"),
        )
    private val route = Route(Page.VISIT, "visit", "job")

    @Test
    fun draftStaysWithItsResultAndOnlyASavedEditIsRemoved() {
        val a = latestResult(listOf(first))!!
        val b = latestResult(listOf(first, second))!!
        val fields =
            mapOf(
                a.field to "Slow",
                "correct" to "Unbound legacy edit",
                "answer-4" to "Stopped",
                "note" to "Observe",
            )
        val kept =
            remainingVisitFields(fields, event("visit", "answer", second.obj("payload")))
                .toMutableMap()
        assertNull(b.payload(kept, emptyMap()))
        assertEquals("Slow", a.payload(kept, emptyMap())?.obj("replacement")?.str("text"))
        kept[b.field] = "Off"
        val payload = b.payload(kept, emptyMap())!!
        assertEquals("b", payload.str("expected_result_id"))
        assertEquals(5, payload.int("corrects_seq"))
        assertEquals(4, payload.obj("replacement").int("for_card_seq"))
        assertEquals(
            mapOf(a.field to "Slow", "correct" to "Unbound legacy edit", "note" to "Observe"),
            remainingVisitFields(kept, event("visit", "correction", payload)),
        )
    }

    @Test
    fun repeatedOfflineEditTargetsOriginalAndExpectsMostRecentResult() {
        val original = first.adding(obj("pending" to true))
        val a = latestResult(listOf(original))!!
        val payload = a.payload(mapOf(a.field to "Slow"), emptyMap())!!
        assertEquals("a", payload.str("corrects_event_id"))
        assertFalse(payload.has("corrects_seq"))
        val edit =
            obj(
                "id" to "edit",
                "kind" to "correction",
                "pending" to true,
                "seq" to 4,
                "payload" to payload,
            )
        val b = latestResult(listOf(original, edit))!!
        assertNull(b.payload(mapOf(b.field to "  Slow  "), emptyMap()))
        val next = b.payload(mapOf(b.field to "Fast"), emptyMap())!!
        assertEquals("edit", next.str("expected_result_id"))
        assertEquals("a", next.str("corrects_event_id"))
        val synced = latestResult(listOf(first, edit))!!
        assertTrue(synced.matches(b))
        assertEquals(
            3,
            synced.payload(mapOf(synced.field to "Fast"), emptyMap())?.int("corrects_seq"),
        )
        assertNull(latestResult(listOf(first, second, edit)))
        val skip =
            obj(
                "kind" to "skip",
                "seq" to 6,
                "payload" to obj("reason" to "no_tool", "for_card_seq" to 5),
            )
        assertNull(latestResult(listOf(skip)))
        assertEquals("edit", latestResult(listOf(first, edit, skip))?.id)
    }

    private fun recorded(unit: String) =
        first.adding(
            obj(
                "kind" to "reading",
                "payload" to
                    obj("for_card_seq" to 2, "quantity" to obj("value" to 42, "unit" to unit)),
            )
        )

    @Test
    fun onlyTheDisplayedQuantityCanBeConfirmedAndSaved() {
        val work = ServiceStub().restore()
        val observation = recorded("VAC")
        val visit =
            obj(
                "id" to "visit",
                "job_id" to "job",
                "status" to "active",
                "events" to JSONArray(listOf(observation)),
            )
        val job =
            obj(
                "id" to "job",
                "assigned_to" to "tech",
                "version" to 1,
                "status" to "in_progress",
                "asset_id" to "unit",
                "asset" to obj("id" to "unit"),
                "session" to visit,
            )
        work.store(route.path, visit)
        work.store("/jobs/job", job)
        val specs =
            mapOf(
                "VAC" to
                    UnitSpec(
                        json(
                            """{"label":"V AC","dimension":"voltage_ac","normal":[0,660],"hard":[0,15000]}"""
                        )
                    )
            )
        val edit = latestResult(listOf(observation))!!
        val normal = edit.entry(mapOf(edit.field to "70"), specs)!!
        val fields = mapOf(edit.field to "700")
        val high = edit.entry(fields, specs)!!
        assertFalse(normal.unusual)
        assertTrue(high.unusual)
        assertNull(
            work.queueCorrection(route, job, edit, mapOf(edit.field to "71"), specs, shown = normal)
        )
        assertNull(work.queueCorrection(route, job, edit, fields, specs, shown = normal))
        assertNull(work.queueCorrection(route, job, edit, fields, specs, shown = high))
        assertNull(
            work.queueCorrection(
                route,
                job,
                edit,
                mapOf(edit.field to "700.0"),
                specs,
                shown = high,
                confirmed = true,
            )
        )
        assertTrue(work.queue.isEmpty())
        val row =
            work.queueCorrection(route, job, edit, fields, specs, shown = high, confirmed = true)!!
        val replacement = row.obj("body").obj("payload").obj("replacement")
        assertTrue(replacement.flag("confirmed_out_of_range"))
        assertEquals(700.0, replacement.obj("quantity").getDouble("value"), 0.0)
        assertEquals("VAC", replacement.obj("quantity").str("unit"))
    }

    @Test
    fun unitOnlyCorrectionUsesSelectedLimitsAndKeepsOtherDrafts() {
        val edit = latestResult(listOf(recorded("Pa")))!!
        val specs =
            mapOf(
                "Pa" to
                    UnitSpec(
                        json(
                            """{"label":"Pa","dimension":"pressure_diff","normal":[-5000,15000],"hard":[-100000,250000]}"""
                        )
                    ),
                "inWC" to
                    UnitSpec(
                        json(
                            """{"label":"in. WC","dimension":"pressure_diff","normal":[-20,60],"hard":[-400,1000]}"""
                        )
                    ),
                "kPa" to
                    UnitSpec(
                        json(
                            """{"label":"kPa","dimension":"pressure_gauge","normal":[-101.3,4500],"hard":[-101.3,20700]}"""
                        )
                    ),
            )
        val fields =
            mapOf(
                edit.field to "42.00",
                edit.unitField to "inWC",
                "unit-correct-b" to "Pa",
                "correct-b" to "12",
            )
        assertEquals(listOf("Pa", "inWC"), edit.units(specs))
        val reversed = specs.toList().reversed().toMap()
        for (source in listOf("Pa", "inWC")) {
            assertEquals(edit.units(specs), meterUnits(source, specs).keys.toList())
            assertEquals(edit.units(specs), meterUnits(source, reversed).keys.toList())
        }
        assertEquals(listOf("kPa"), meterUnits("kPa", specs).keys.toList())
        assertTrue(meterUnits("unknown", specs).isEmpty())
        assertNull(edit.entry(mapOf(edit.field to "42.00"), specs))
        assertNull(edit.entry(mapOf(edit.field to "43", edit.unitField to "kPa"), specs))
        assertNull(edit.entry(mapOf(edit.field to "43", edit.unitField to "unknown"), specs))
        assertNull(edit.entry(mapOf(edit.field to "1001", edit.unitField to "inWC"), specs))
        val shown = edit.entry(fields, specs)!!
        val payload = edit.payload(fields, specs, shown = shown)!!
        val replacement = payload.obj("replacement")
        assertEquals("inWC", replacement.obj("quantity").str("unit"))
        assertEquals(42.0, replacement.obj("quantity").getDouble("value"), 0.0)
        assertEquals(false, replacement.opt("confirmed_out_of_range"))
        assertEquals(
            mapOf("unit-correct-b" to "Pa", "correct-b" to "12"),
            remainingVisitFields(fields, event("visit", "correction", payload)),
        )
        val pascals = edit.entry(mapOf(edit.field to "50"), specs)!!
        assertNull(
            edit.payload(
                mapOf(edit.field to "50", edit.unitField to "inWC"),
                specs,
                shown = pascals,
            )
        )
        val high = mapOf(edit.field to "70", edit.unitField to "inWC")
        val unusual = edit.entry(high, specs)!!
        assertTrue(unusual.unusual)
        assertNull(
            edit.payload(mapOf(edit.field to "70"), specs, shown = unusual, confirmed = true)
        )
    }

    @Test
    fun safetyStopAllowsCorrectionWithoutRevivingGuidance() {
        val work = ServiceStub().restore()
        val stop =
            obj(
                "kind" to "skip",
                "seq" to 5,
                "payload" to obj("reason" to "unsafe", "for_card_seq" to 4),
            )
        val visit =
            obj(
                "id" to "visit",
                "job_id" to "job",
                "status" to "active",
                "events" to JSONArray(listOf(first, stop)),
            )
        val job =
            obj(
                "id" to "job",
                "assigned_to" to "tech",
                "version" to 1,
                "status" to "in_progress",
                "asset_id" to "unit",
                "asset" to obj("id" to "unit"),
                "session" to visit,
            )
        work.store(route.path, visit)
        work.store("/jobs/job", job)
        val edit = latestResult(visit.rows("events"))!!
        val row = work.queueCorrection(route, job, edit, mapOf(edit.field to "Slow"), emptyMap())!!
        assertEquals(3, row.obj("body").obj("payload").int("corrects_seq"))
        val view = work.displayVisit(visit)
        assertEquals("Slow", latestResult(view.rows("events"))?.text)
        assertTrue(view.rows("events").any(::safetyStop))
        assertNull(currentCard(view))
        assertFalse(awaitingCheck(view))
        assertTrue(
            runCatching { work.queueDecision(route, job, visit, 4, true, emptyMap()) }.isFailure
        )
    }

    @Test
    fun saveRechecksAssignmentAndLatestResultBeforeEnqueue() {
        val work = ServiceStub().restore()
        val visit =
            obj(
                "id" to "visit",
                "job_id" to "job",
                "status" to "active",
                "events" to JSONArray(listOf(first)),
            )
        val job =
            obj(
                "id" to "job",
                "assigned_to" to "tech",
                "version" to 1,
                "status" to "in_progress",
                "asset_id" to "unit",
                "asset" to obj("id" to "unit"),
                "session" to visit,
            )
        val edit = latestResult(listOf(first))!!
        val fields = mapOf(edit.field to "Slow", "note" to "Keep")
        work.store(route.path, visit)
        work.store("/jobs/job", job.adding(obj("assigned_to" to "other")))
        assertTrue(
            runCatching { work.queueCorrection(route, job, edit, fields, emptyMap()) }.isFailure
        )
        work.store("/jobs/job", job)
        work.store(route.path, visit.adding(obj("events" to JSONArray(listOf(first, second)))))
        assertNull(work.queueCorrection(route, job, edit, fields, emptyMap()))
        assertTrue(work.queue.isEmpty())
        val current = latestResult(listOf(first, second))!!
        val row =
            work.queueCorrection(
                route,
                job,
                current,
                mapOf(current.field to "Off", "note" to "Keep"),
                emptyMap(),
            )!!
        assertEquals("b", row.obj("body").obj("payload").str("expected_result_id"))
        assertEquals("Keep", work.drafts.obj(route.draft).str("note"))
        assertFalse(work.drafts.obj(route.draft).has(current.field))
        assertNull(
            work.queueCorrection(route, job, current, mapOf(current.field to "Off"), emptyMap())
        )
        assertEquals(1, work.queue.size)
    }
}
