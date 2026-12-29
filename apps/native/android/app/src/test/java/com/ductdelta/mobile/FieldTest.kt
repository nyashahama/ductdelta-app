package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class FieldTest {
    @Test
    fun normalizeBuildOriginsAndRejectUnsafeLocations() {
        assertEquals(
            "https://field.example.test",
            canonicalOrigin("HTTPS://Field.Example.Test:443/", false),
        )
        assertEquals(
            "https://field.example.test:8443",
            canonicalOrigin("https://Field.Example.Test:8443", false),
        )
        assertEquals("http://127.0.0.1:8787", canonicalOrigin("http://127.0.0.1:8787", true))
        for (invalid in
            listOf(
                "",
                "https://localhost",
                "https://example.test:0",
                "https://user@field.test",
                "https://field.test:99999",
                "https://127.0.0.1",
                "https://0.0.0.0",
                "https://localhost.",
                "https://field.test/path",
                "https://field.test?hint=yes",
                "http://field.test",
            )) {
            assertNull(invalid, canonicalOrigin(invalid, false))
        }
    }

    @Test
    fun reviewedAudioAndUnrelatedDraftSurvival() {
        val typed = diagnosisRequest("j", "a", "Noise", emptyList(), obj())
        val spoken = diagnosisRequest("j", "a", "Noise", emptyList(), typed, "clip")
        assertEquals("voice", spoken.str("source"))
        assertEquals("clip", spoken.str("audio_key"))
        assertNotEquals(spoken.id, typed.id)
        assertEquals(spoken.id, diagnosisRequest("j", "a", "Noise", emptyList(), spoken, "clip").id)
        assertNotEquals(spoken.id, diagnosisRequest("j", "a", "Noise", emptyList(), spoken).id)
        val fields = mapOf("answer-4" to "Typed", "answer-2" to "Older", "note" to "Private")
        val answer = event("v", "answer", obj("for_card_seq" to 4, "text" to "Typed"))
        assertEquals(
            mapOf("answer-2" to "Older", "note" to "Private"),
            remainingVisitFields(fields, answer),
        )
        val choice = event("v", "answer", obj("for_card_seq" to 4, "choice" to "No"))
        assertEquals(fields, remainingVisitFields(fields, choice))
        val photo = event("v", "photo", obj("caption" to "Private"))
        assertEquals(
            mapOf("answer-2" to "Older", "answer-4" to "Typed"),
            remainingVisitFields(fields, photo),
        )
        val clip = event("v", "audio", obj("for_card_seq" to 4))
        assertEquals(fields, remainingVisitFields(fields, clip))
        val gate = VoiceGate()
        val early = gate.begin(true)
        gate.cancel()
        val current = gate.begin(false)
        assertFalse(gate.canStart(early, true))
        assertFalse(gate.canStart(current, false))
        assertTrue(gate.canStart(current, true))
        assertEquals(TakeResult.REVIEW, gate.finish(current, TakeEnd.LIMIT))
        assertEquals(TakeResult.DISCARD, gate.finish(current, TakeEnd.SEND))
        val hold = gate.begin(true)
        assertEquals(TakeResult.SUBMIT, gate.finish(hold, TakeEnd.RELEASE))
    }

    @Test
    fun identifiers() {
        assertTrue(
            uuid7()
                .matches(
                    Regex("[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
                )
        )
    }

    @Test
    fun onlyReviewedCurrentAdviceIsUsable() {
        fun example() =
            json(
                """{"id":"visit","status":"active","events":[
          {"seq":1,"kind":"symptom","payload":{"text":"No cooling"}},
          {"seq":2,"kind":"step_card","payload":{"step_number":1,"for_seq":1,
            "card":{"kind":"inspect","title":"Check","instruction":"Read the display","safety":[],
              "citations":[{"source":"page","id":"page","claim":"Example","verified":true}]},
            "validation":{"evidence_reviewed":true,"unverified_claims":false,"escalation":false}}}]}"""
            )
        val session = example()
        assertNotNull(currentCard(session))
        val gap = example().put("step_count", 2)
        assertNull(currentCard(gap))
        assertEquals("Update visit · New check available", visitPreview(gap, ""))
        val lastAnswer = gap.adding(obj())
        lastAnswer
            .getJSONArray("events")
            .put(obj("kind" to "answer", "seq" to 3, "payload" to obj("for_card_seq" to 2)))
        assertTrue(awaitingCheck(lastAnswer))
        assertEquals(progressLabel(""), visitPreview(lastAnswer, ""))
        gap.rows("events").last().obj("payload").put("step_number", 3)
        assertNotNull(currentCard(gap))
        fun invalid(edit: (Record) -> Unit) {
            val changed = example()
            edit(changed.rows("events").last().obj("payload"))
            assertNull(currentCard(changed))
        }
        invalid { it.obj("card").rows("citations").first().put("verified", false) }
        invalid { it.obj("card").rows("citations").first().put("source", "unknown") }
        invalid { it.obj("card").rows("citations").first().put("id", "../other") }
        invalid { it.obj("card").put("kind", "test") }
        invalid { it.obj("validation").put("unverified_claims", "false") }
        invalid { it.obj("validation").put("evidence_reviewed", 1) }
        invalid { it.obj("validation").put("escalation", true) }
        invalid { it.obj("validation").put("technician_stopped", true) }
        invalid { it.put("for_seq", 4) }
        val spoken = example()
        spoken
            .getJSONArray("events")
            .put(
                obj(
                    "id" to "a",
                    "kind" to "audio",
                    "seq" to 3,
                    "payload" to obj("for_card_seq" to 2, "duration_ms" to 2100),
                )
            )
        assertNotNull(currentCard(spoken))
        assertTrue(waitingForSpeech(spoken, 2))
        val typed =
            obj(
                "id" to "answer",
                "kind" to "answer",
                "seq" to 4,
                "payload" to obj("for_card_seq" to 2, "text" to "Off"),
            )
        val later = example().rows("events")[1].put("seq", 5)
        later.obj("payload").put("for_seq", 4).put("step_number", 2)
        val late =
            obj(
                "id" to "spoken",
                "kind" to "transcript",
                "seq" to 6,
                "payload" to obj("audio_seq" to 3, "text" to "Off"),
            )
        val next = json(spoken.toString())
        next.getJSONArray("events").put(typed).put(later).put(late)
        assertEquals(5, currentCard(next)?.int("seq"))
        assertFalse(waitingForSpeech(next, 5))
        assertFalse(awaitingCheck(next))
        spoken.getJSONArray("events").put(late.adding(obj("seq" to 4)))
        assertNull(currentCard(spoken))
        assertTrue(awaitingCheck(spoken))
        val outbox = listOf(event("visit", "skip", obj("reason" to "unsafe", "for_card_seq" to 2)))
        val unsafe = sessionView(session, outbox)
        assertNull(currentCard(unsafe))
        assertFalse(awaitingCheck(unsafe))
        val answered =
            sessionView(
                session,
                listOf(event("visit", "answer", obj("for_card_seq" to 2, "text" to "Blank"))),
            )
        assertNull(currentCard(answered))
        assertFalse(awaitingCheck(answered))
        answered.rows("events").last().remove("pending")
        assertTrue(awaitingCheck(answered))
    }

    @Test
    fun offlineJobAndEquipmentStayTogether() {
        val queue =
            listOf(
                change("job", "/jobs", obj("id" to "job", "reported_fault" to "Rattle")),
                change("job", "/sites", obj("id" to "s", "name" to "Gym")),
                change("job", "/assets", obj("id" to "a", "site_id" to "s", "model_text" to "ABC")),
                change("job", "/jobs/job", obj("asset_id" to "a"), "PATCH", 1),
            )
        val visible = jobView(obj("id" to "job"), queue)
        assertTrue(visible.flag("pending"))
        assertEquals("Rattle", visible.str("reported_fault"))
        assertEquals("Gym", visible.obj("asset").str("site_name"))
        assertEquals("ABC", visible.obj("asset").str("model_text"))
        assertFalse(jobView(obj("id" to "other"), queue).flag("pending"))
        val changed = jobView(obj("id" to "job", "version" to 3, "asset_id" to "b"), queue.drop(1))
        assertEquals("b", changed.str("asset_id"))
        assertTrue(changed.flag("pending"))
    }

    @Test
    fun scopeAndExpiry() {
        val server = "https://field.example.test"
        val profile =
            obj(
                "origin" to server,
                "token" to "synthetic",
                "expires_at" to "2025-01-01T00:00:00Z",
                "tenant" to obj("id" to "a"),
                "user" to obj("id" to "b", "role" to "tech", "active" to true),
            )
        assertTrue(validSession(server, profile, java.time.Instant.EPOCH))
        assertFalse(validSession("https://other.example.test", profile, java.time.Instant.EPOCH))
        assertFalse(validSession(server, profile, java.time.Instant.ofEpochSecond(2000000000)))
        assertNotEquals(
            profileScope(server, profile),
            profileScope(server, profile.adding(obj("tenant" to obj("id" to "c")))),
        )
        assertFalse(allowedOrigin("https://user@example.test", true))
        assertFalse(allowedOrigin("http://127.0.0.1:8787", false))
        assertTrue(allowedOrigin("http://127.0.0.1:8787", true))
    }

    @Test
    fun replayOnlyConfirmedChanges() {
        val a = change("a", "/jobs/a", obj("asset_id" to "b"), "PATCH", 3)
        val b = change("a", "/jobs/a/close", obj())
        val c = event("c", "note", obj("text" to "test"))
        val ok =
            obj(
                "id" to a.id,
                "status" to 200,
                "body" to obj("id" to "a", "asset_id" to "b", "version" to 4, "status" to "open"),
            )
        val wrong = ok.adding(obj("body" to obj("id" to "wrong")))
        assertEquals(a.id, reconcile(listOf(a), listOf(wrong)).single().id)
        val unrelated =
            obj("id" to c.id, "status" to 201, "body" to obj("session" to obj("id" to "d")))
        assertEquals(c.id, reconcile(listOf(c), listOf(unrelated)).single().id)
        assertEquals("\"3\"", a.str("if_match"))
        assertEquals(a.id, reconcile(listOf(a), listOf(ok, ok)).single().id)
        assertEquals(a.id, reconcile(listOf(a), emptyList()).single().id)
        assertTrue(reconcile(listOf(a), listOf(ok)).isEmpty())
        val remaining =
            reconcile(
                listOf(a, b, c),
                listOf(obj("id" to a.id, "status" to 412), obj("id" to b.id, "status" to 424)),
            )
        assertEquals(listOf(c.id), sendable(remaining).map { it.id })
        assertEquals(a.id, remaining.first().str("idempotency_key"))
    }

    @Test
    fun conversionAndPrecision() {
        assertEquals("degC", preferredUnit("degF", "metric"))
        assertEquals("inWC", preferredUnit("Pa", "imperial"))
        assertNull(convertReading(1.0, "ohm", "degC"))
        assertEquals(689.4757293168, convertReading(100.0, "psig", "kPa")!!, 1e-9)
        assertEquals(249.08891, convertReading(1.0, "inWC", "Pa")!!, 1e-9)
        val expected = obj("unit" to "degF", "value" to 68, "tolerance" to 9)
        val boundary = meterScale(expected, "degC", 25.0)!!
        assertEquals(20.0, boundary.target, 1e-10)
        assertEquals(5.0, boundary.tolerance!!, 1e-10)
        assertEquals("Within range", boundary.comparison("°C"))
        assertEquals("2 °C above range", meterScale(expected, "degC", 27.0)!!.comparison("°C"))
        assertEquals("0.2 °C below range", meterScale(expected, "degC", 14.8)!!.comparison("°C"))
        assertEquals("-0.", pressMeterKey("-", "."[0]))
        val digits = "12345678901234567".fold("") { text, key -> pressMeterKey(text, key) }
        assertEquals("1234567890123456", digits)
        assertEquals("-42", pressMeterKey("42", '±'))
        assertEquals("0.00000001", formatReading(1e-8))
    }

    @Test
    fun readingBounds() {
        val units = json(java.io.File("../../shared/units.json").readText())
        assertEquals(14, units.length())
        for (key in units.keys()) {
            val spec = UnitSpec(units.obj(key))
            assertNull(spec.parse("1e2"))
            assertNull(spec.parse("NaN"))
            assertNull(spec.parse((spec.hard.start - 1).toString()))
            assertNull(spec.parse((spec.hard.endInclusive + 1).toString()))
        }
        assertEquals(-1.5, UnitSpec(units.obj("degC")).parse("-1,5"))
        assertFalse(700.0 in UnitSpec(units.obj("VAC")).normal)
    }
}
