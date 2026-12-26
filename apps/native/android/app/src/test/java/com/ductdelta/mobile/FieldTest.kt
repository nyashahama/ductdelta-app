package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class FieldTest {
    @Test fun identifiers() {
        assertTrue(uuid7().matches(Regex("[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")))
    }

    @Test fun unsafeOrUnsupportedAdviceIsNeverShown() {
        val session = json("""{"status":"active","events":[{"seq":2,"kind":"step_card","payload":{"card":{"kind":"test","title":"Do this","citations":[{"verified":false}]},"validation":{"evidence_reviewed":true}}}]}""")
        assertNull(currentCard(session))
        session.rows("events").first().obj("payload").obj("card").rows("citations").first().put("verified", true)
        assertNotNull(currentCard(session))
        session.getJSONArray("events").put(obj("seq" to 3, "kind" to "skip", "payload" to obj("reason" to "unsafe")))
        assertNull(currentCard(session))
    }

    @Test fun scopeAndExpiry() {
        val server = "https://field.example.test"
        val profile = obj("origin" to server, "token" to "synthetic", "expires_at" to "2025-01-01T00:00:00Z",
            "tenant" to obj("id" to "a"), "user" to obj("id" to "b", "role" to "tech", "active" to true))
        assertTrue(validSession(server, profile, java.time.Instant.EPOCH))
        assertFalse(validSession("https://other.example.test", profile, java.time.Instant.EPOCH))
        assertFalse(validSession(server, profile, java.time.Instant.ofEpochSecond(2000000000)))
        assertNotEquals(profileScope(server, profile), profileScope(server, profile.adding(obj("tenant" to obj("id" to "c")))))
        assertFalse(allowedOrigin("https://user@example.test", true))
        assertFalse(allowedOrigin("http://127.0.0.1:8787", false))
        assertTrue(allowedOrigin("http://127.0.0.1:8787", true))
    }

    @Test fun replayOnlyConfirmedChanges() {
        val a = change("a", "/jobs/a", obj("asset_id" to "b"), "PATCH", 3)
        val b = change("a", "/jobs/a/close", obj())
        val c = event("c", "note", obj("text" to "test"))
        val ok = obj("id" to a.id, "status" to 200)
        assertEquals("\"3\"", a.str("if_match"))
        assertEquals(a.id, reconcile(listOf(a), listOf(ok, ok)).single().id)
        assertEquals(a.id, reconcile(listOf(a), emptyList()).single().id)
        assertTrue(reconcile(listOf(a), listOf(ok)).isEmpty())
        val remaining = reconcile(listOf(a, b, c), listOf(obj("id" to a.id, "status" to 412), obj("id" to b.id, "status" to 424)))
        assertEquals(listOf(c.id), sendable(remaining).map { it.id })
        assertEquals(a.id, remaining.first().str("idempotency_key"))
    }

    @Test fun readingBounds() {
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
