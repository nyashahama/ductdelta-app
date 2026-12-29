package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class EditDifferenceTests {
    private val original =
        mapOf(
            "root_cause" to "Open fuse",
            "action" to "Replaced fuse",
            "notes" to "Check\nagain",
            "result" to "restored",
            "restored" to "Test passed",
            "after" to "-2.125",
            "codes" to "E1, E1, E2",
            "parts" to "1",
            "part0" to "F1",
            "desc0" to "Fuse",
            "qty0" to "1",
            "gas" to "1",
            "type0" to "R-410A",
            "charged0" to "0.5",
            "recovered0" to "0",
        )

    @Test
    fun comparesOnlySubmittedValues() {
        val fields =
            original +
                mapOf(
                    "root_cause" to " Open fuse ",
                    "action" to "Replaced fuse\n",
                    "notes" to "Check\nagain  ",
                    "restored" to " Test\n passed ",
                    "unverified" to "Unused reason",
                    "after" to "-02,1250",
                    "confirmAfter" to "",
                    "previousAfter" to "3",
                    "codes" to " e1,E1, e2 ",
                    "pendingCode" to " e2, ",
                    "part0" to " F1 ",
                    "desc0" to "Fuse ",
                    "qty0" to "01,00",
                    "type0" to " r-410a ",
                    "charged0" to ",50",
                    "recovered0" to "0.00",
                    "_editRequest" to "id",
                    "_editBody" to "body",
                    "_editSource" to "source",
                )
        assertFalse(changedReportEdits(original, fields))
    }

    @Test
    fun preservesEachEditAndUnfinishedInput() {
        for ((name, value) in
            listOf(
                "root_cause" to "",
                "action" to "New work",
                "notes" to "Check again",
                "restored" to "Test failed",
                "result" to "unverified",
                "after" to "",
                "after" to "-2.126",
                "after" to "-2.125e0",
                "after" to "-2.125000000000000",
                "codes" to "E1, E2",
                "pendingCode" to "e2, e3",
                "pendingCode" to "A".repeat(41),
                "part0" to "f1",
                "desc0" to "",
                "qty0" to "1.",
                "qty0" to "1.000",
                "qty0" to "2",
                "type0" to "R22",
                "charged0" to ".51",
                "recovered0" to "",
                "recovered0" to "0,",
                "removePart0" to "yes",
                "removeGas0" to "yes",
            )) {
            assertTrue("$name = $value", changedReportEdits(original, original + (name to value)))
        }
    }

    @Test
    fun comparesOnlyTheSelectedResultAndItsEvidence() {
        val saved = mapOf("result" to "unverified", "unverified" to "No access")
        val fields = saved + ("restored" to "Rechecked")
        assertFalse(changedReportEdits(saved, fields))
        assertTrue(changedReportEdits(saved, fields + ("unverified" to "No power")))
    }

    @Test
    fun compareLiveRowsInSubmissionOrder() {
        val rows = SupplyRows(original)
        val added = original + rows.addPart() + rows.addGas("R22")
        assertTrue(changedReportEdits(original, added))
        val removed = added + mapOf("removePart1" to "yes", "removeGas1" to "yes")
        assertFalse(changedReportEdits(original, removed))
        val replaced =
            removed - "removePart1" +
                mapOf("removePart0" to "yes", "part1" to "F1", "desc1" to "Fuse")
        assertFalse(changedReportEdits(original, replaced))
        assertTrue(changedReportEdits(original, replaced + ("qty1" to "1,")))
    }

    @Test
    fun invalidCountersCannotHidePartialRows() {
        val partial = mapOf("parts" to "bad", "part0" to "F1")
        assertTrue(changedReportEdits(emptyMap(), partial))
        assertFalse(changedReportEdits(partial, partial + ("_editRequest" to "id")))
        assertTrue(changedReportEdits(emptyMap(), mapOf("gas" to "0", "type0" to "R22")))
    }
}
