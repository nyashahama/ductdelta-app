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
}
