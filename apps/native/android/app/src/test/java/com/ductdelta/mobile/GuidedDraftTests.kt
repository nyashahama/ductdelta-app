package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class GuidedDraftTests {
    private val draft =
        mapOf(
            "_evidence" to "old\nclear\naccept\n",
            "proposal" to "Disputed cause",
            "accepted" to "yes",
            "root_cause" to "Disputed cause",
            "action" to "Suggested action",
            "parts" to "1",
            "part0" to "Disputed part",
            "qty0" to "2",
            "result" to "restored",
            "restored" to "Old result",
            "symptom" to "Fan stalled",
            "notes" to "My observation",
        )

    @Test
    fun suggestedDetailsMustNotFollowAnEndedOrUnidentifiedVisit() {
        val revised = reviewRepair(draft, "old\nclear\nupdated\n", false)
        assertEquals(draft["action"], revised["action"])
        for (form in listOf(draft, revised, draft - "_evidence")) {
            for (fingerprint in listOf("\nclear\n\n", "replacement\nclear\naccept\n")) {
                val fresh = reviewRepair(form, fingerprint, false)
                for (name in
                    listOf(
                        "root_cause",
                        "proposal",
                        "accepted",
                        "result",
                        "restored",
                        "action",
                        "parts",
                        "part0",
                        "qty0",
                    )) assertNull(name, fresh[name])
                assertEquals(draft["notes"], fresh["notes"])
                assertEquals(draft["symptom"], fresh["symptom"])
                assertNotNull(fresh["_original"])
                assertEquals(fresh, reviewRepair(fresh, fingerprint, false))
            }
        }
        val manual =
            reviewRepair(
                mapOf(
                    "action" to "My own work",
                    "notes" to "Inspection",
                    "_evidence" to "old\nclear\n\n",
                ),
                "\nclear\n\n",
                false,
            )
        assertEquals("My own work", manual["action"])
    }

    @Test
    fun listAndMigratedPreviewNeverRevealUncheckedGuidance() {
        val route = Route(Page.REPAIR, "job", "unit", 3)
        assertFalse(draftPreview(route, Record(draft)).contains("Disputed"))
        assertFalse(draftPreview(route, Record(draft - "symptom")).contains("Disputed"))
        assertEquals("Check job", draftPreview(route, obj("root_cause" to "My own observation")))
        assertEquals(
            "No site selected",
            draftPreview(Route(Page.NEW), obj("fault" to "Freezer failed")),
        )
        assertFalse(
            draftPreview(Route(Page.READING), obj("reading" to "123.45")).contains("123.45")
        )
        val name = "repair:session:" + uuid7()
        for (raw in
            listOf(
                """{"proposal":2,"input":{"rootCause":"Disputed","parts":["Disputed"]}}""",
                """{"proposal":null,"technicianStopped":true,"input":{"action":"Disputed"}}""",
                "Disputed",
            )) {
            val note = EarlierNote(obj("name" to name, "original" to raw))
            assertFalse(note.text.contains("Disputed"))
            assertFalse(note.canCopy)
        }
        val stopped =
            EarlierNote(
                obj(
                    "name" to name,
                    "original" to
                        """{"proposal":3,"technicianStopped":true,"form":{"root_cause":"Disputed","notes":"My own note","action":"Disputed"}}""",
                )
            )
        assertTrue(stopped.text.contains("My own note"))
        assertFalse(stopped.text.contains("Disputed"))
        assertFalse(stopped.canCopy)
        val manual =
            EarlierNote(
                obj(
                    "name" to name,
                    "original" to """{"proposal":null,"input":{"notes":"Personal"}}""",
                )
            )
        assertTrue(manual.text.contains("Personal"))
        assertTrue(manual.canCopy)
    }
}
