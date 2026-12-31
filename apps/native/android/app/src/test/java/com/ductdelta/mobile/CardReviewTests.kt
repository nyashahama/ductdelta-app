package com.ductdelta.mobile

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class CardReviewTests {
    private fun visit(edits: Record = obj(), version: Any = 1): Record {
        val session = json(
            """{"status":"active","events":[
            {"seq":1,"kind":"symptom"},
            {"seq":2,"kind":"step_card","payload":{"v":1,"for_seq":1,"step_number":1,
            "validation":{"evidence_reviewed":true,"escalation":false,"unverified_claims":false},
            "card":{"kind":"inspect","title":"Panel","instruction":"Read display",
            "safety":["Leave guards in place"],"hypotheses":[],
            "citations":[{"source":"page","id":"p","claim":"Use A1, (B2) or FAN-440.1.","verified":true}]}}}]}"""
        )
        val payload = session.rows("events").last().obj("payload")
        payload.put("v", version).put("card", payload.obj("card").adding(edits))
        return session
    }

    @Test
    fun onlyCompletePartsCanReachARepairProposal() {
        val proposal = obj("cause" to "Worn belt", "action" to "Replace", "confidence" to 0.8)
        val part = obj("part_number" to "A1", "description" to "Belt")
        fun check(edits: Record) =
            currentCard(visit(obj("kind" to "conclude", "conclusion" to proposal.adding(edits))))
        assertNotNull(check(obj()))
        val second = obj("part_number" to "B2", "description" to "")
        assertNotNull(check(obj("parts" to JSONArray().put(part).put(second))))
        assertNull(check(obj("confidence" to "0.8")))
        fun numbered(number: String) = obj("parts" to JSONArray().put(part.adding(obj("part_number" to number))))
        for (number in listOf("FAN", "FAN-440", "440.1", "FAN-440.2", "a1", "A1 "))
            assertNull(number, check(numbered(number)))
        assertNotNull(check(numbered("FAN-440.1")))
        val history = obj("source" to "fix_record", "id" to "f", "verified" to true, "claim" to "Use A1.")
        val repair = proposal.adding(numbered("A1"))
        assertNull(currentCard(visit(obj(
            "kind" to "conclude", "conclusion" to repair, "citations" to JSONArray().put(history),
        ))))
        for (bad in listOf(
            "A1",
            JSONArray().put(part).put("missing"),
            JSONArray().put(obj("part_number" to "A1")),
            JSONArray().put(part.adding(obj("description" to 1))),
            JSONArray().put(part.adding(obj("part_number" to " "))),
            JSONArray().put(part.adding(obj("part_number" to "A".repeat(61)))),
            JSONArray().put(part.adding(obj("description" to "🧊".repeat(201)))),
        )) assertNull(check(obj("parts" to bad)))
    }

    @Test
    fun textFollowsServerScalarLimitsAndVersion() {
        assertNotNull(currentCard(visit(obj("title" to "🧊".repeat(120)))))
        assertNull(currentCard(visit(obj("title" to "e\u0301".repeat(61)))))
        assertNull(currentCard(visit(obj("safety" to JSONArray().put("Check\u0000guard")))))
        val bad = obj("cause" to "Loose belt", "likelihood" to "0.5")
        assertNull(currentCard(visit(obj("hypotheses" to JSONArray().put(bad)))))
        assertNull(currentCard(visit(version = 2)))
        assertNull(currentCard(visit(version = true)))
        val damaged = visit()
        damaged.getJSONArray("events").put("unreadable")
        assertNull(currentCard(damaged))
    }

    @Test
    fun expectedReadingsMatchTheCatalogAtBothLimits() {
        val specs = json(java.io.File("../../shared/units.json").readText())
        assertEquals(measurementUnits, specs.keys().asSequence().toSet())
        for (name in measurementUnits) {
            val spec = UnitSpec(specs.obj(name))
            fun advertised(target: Double): Boolean {
                val expected = obj("unit" to name, "value" to target)
                return currentCard(visit(obj("kind" to "test", "expected" to expected))) != null
            }
            assertTrue(name, advertised(spec.hard.start))
            assertTrue(name, advertised(spec.hard.endInclusive))
            assertFalse(name, advertised(Math.nextDown(spec.hard.start)))
            assertFalse(name, advertised(Math.nextUp(spec.hard.endInclusive)))
        }
        val huge = obj("unit" to "psig", "value" to 1, "tolerance" to Double.MAX_VALUE)
        assertNull(currentCard(visit(obj("kind" to "test", "expected" to huge))))
        assertNull(meterScale(huge, "kPa", 2.0))
        val overflow = obj("unit" to "inWC", "value" to 1, "tolerance" to 1e307)
        assertNotNull(meterScale(overflow, "inWC", null))
        assertNull(meterScale(overflow, "Pa", null))
        assertNull(currentCard(visit(obj("kind" to "test", "expected" to overflow))))
    }

    @Test
    fun aDamagedReplacementNeverRestoresAPreviousInstruction() {
        val original = visit()
        val events = original.getJSONArray("events")
        val check = events.getJSONObject(1)
        val payload = check.obj("payload").adding(obj("v" to 2))
        events.put(check.adding(obj("seq" to 3, "payload" to payload)))
        assertNull(currentCard(original))
        events.put(obj("seq" to 4, "kind" to "skip", "payload" to obj("reason" to "unsafe")))
        events.put(check.adding(obj("seq" to 5)))
        assertNull(currentCard(original))
    }
}
