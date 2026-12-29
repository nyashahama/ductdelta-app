package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class ReportTest {
    @Test
    fun freshDecisionWhenStoppedOrEvidenceChanges() {
        val draft =
            mapOf(
                "proposal" to "Disputed cause",
                "root_cause" to "Disputed cause",
                "accepted" to "yes",
                "part0" to "suggested",
                "parts" to "1",
                "result" to "restored",
                "action" to "Suggested work",
                "notes" to "My observations",
                "after" to "44",
                "_evidence" to "visit\nclear\na\n",
            )
        assertEquals(draft, reviewRepair(draft, "visit\nclear\na\n", false))
        val changed = reviewRepair(draft, "visit\nclear\nb\n", false)
        assertEquals(draft["action"], changed["action"])
        assertNull(changed["result"])
        assertNull(changed["after"])
        val held = reviewRepair(draft, "c", true)
        assertNull(held["root_cause"])
        assertNull(held["part0"])
        assertNull(held["action"])
        assertEquals(draft["notes"], held["notes"])
        assertNotNull(held["_original"])
        assertEquals(held, reviewRepair(held, "c", true))
    }

    @Test
    fun serviceStatementsMatchOfficeRules() {
        for (invalid in
            listOf(
                "",
                "...",
                "n/a",
                "Not tested",
                "We couldn't test because power was off.",
                "The unit isn’t working",
                "No test done",
                "Replaced fan. Final test failed.",
                "System hasn't been checked",
            )) {
            assertFalse(invalid, verificationAllowed("restored", invalid))
        }
        assertTrue(verificationAllowed("restored", "Could not test earlier. Fan now working."))
        assertFalse(verificationAllowed("unverified", "—"))
        assertTrue(verificationAllowed("unverified", "No test possible"))
        val legacy =
            obj(
                "service_result" to "restored",
                "action" to "Replaced fan",
                "notes" to "Private\nVerification: Good",
            )
        assertFalse(customerReport(legacy).contains("working"))
        assertFalse(customerReport(legacy).contains("Private"))
        val checked = legacy.adding(obj("notes" to "Verification: Fan on\nPrivate"))
        assertTrue(customerReport(checked).contains("working"))
        assertFalse(customerReport(checked).contains("Private"))
    }

    @Test
    fun repairCheckNeedsSourceStepAndOriginalValue() {
        val unit =
            UnitSpec(
                json(
                    """{"label":"°F","dimension":"temperature","normal":[0,130],"hard":[-459,2000]}"""
                )
            )
        val evidence = RepairEvidence(obj("step" to 4, "seq" to 12), "degF", unit, 55.25)
        val value = "Repair check (step 4, ref 12): 55.25 °F before, 65 °F after."
        assertEquals(value, evidence.line(65.0))
        assertEquals(65.0, evidence.read(value + "\nMore notes"))
        assertEquals(65.0, evidence.read(value.replace("4, ref ", "")))
        for (changed in listOf("ref 13", "ref 23", "ref 4")) assertNull(
            evidence.read(value.replace("ref 12", changed))
        )
        assertNull(evidence.read(value.replace("55.25", "55")))
        assertNull(evidence.read(value.replace("65", "-500")))
        assertNull(evidence.read(value.replace("°F", "°C")))
        assertEquals(
            value.replace("4, ref ", ""),
            evidence.line(65.0, value.replace("4, ref ", "")),
        )
        assertNull(amount("10.001"))
        assertNull(amount("1e2"))
        assertNull(amount("-1"))
        assertEquals(1.25, amount("1,25"))
    }
}
