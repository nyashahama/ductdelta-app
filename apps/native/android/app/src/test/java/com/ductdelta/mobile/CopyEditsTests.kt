package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class CopyEditsTests {
    @Test
    fun earlierReviewDistinguishesDraftTextFromTheChosenServiceResult() {
        val form =
            mapOf(
                "restored" to "Airflow 480",
                "unverified" to "Power off",
                "_previousVerification" to "Old reading",
            )
        val first = editSummary(form, earlier = true)
        assertTrue(first.contains("Draft verification\nAirflow 480"))
        assertTrue(first.contains("Draft reason\nPower off"))
        assertTrue(first.contains("Previous check\nOld reading"))
        assertFalse(first.contains("Service at visit"))
        val withResult = form + ("result" to "restored")
        val chosen = editSummary(withResult, earlier = true)
        assertTrue(chosen.contains("Verification\nAirflow 480"))
        assertFalse(chosen.contains("Draft verification"))
        assertTrue(chosen.contains("Draft reason\nPower off"))
        assertFalse(editSummary(withResult).contains("Power off"))
    }

    private val source =
        RepairEvidence(
            obj("step" to 4, "seq" to 12),
            "degF",
            UnitSpec(
                json(
                    """{"label":"°F","dimension":"temperature","normal":[0,130],"hard":[-459,2000]}"""
                )
            ),
            55.25,
        )

    @Test
    fun copyPreservesUnfinishedInputsAndOnlyActiveRows() {
        val fields =
            mapOf(
                "root_cause" to "Open fuse",
                "action" to "Replaced fuse",
                "notes" to "  Private remarks\nCheck again  ",
                "result" to "unverified",
                "unverified" to "Site locked\nNo access",
                "restored" to "hidden check",
                "after" to "-1,?",
                "previousAfter" to "hidden reading",
                "confirmAfter" to "hidden confirmation",
                "codes" to "E1, E1",
                "pendingCode" to "e2, e4,",
                "parts" to "2",
                "part0" to "hidden part",
                "removePart0" to "yes",
                "part1" to "F1",
                "desc1" to "Quick fuse",
                "qty1" to "2,",
                "gas" to "2",
                "type0" to "r-410a",
                "recovered0" to "0",
                "charged0" to "-3.000",
                "type1" to "hidden gas",
                "removeGas1" to "yes",
                "_editRequest" to "hidden key",
                "_original" to "hidden draft",
                "proposal" to "hidden suggestion",
                "_previousVerification" to "hidden reason",
                "job_id" to "hidden ID",
            )
        val text = editSummary(fields, source)
        for (part in
            listOf(
                "Unsaved report edits",
                "Open fuse",
                "Replaced fuse",
                "  Private remarks\nCheck again  ",
                "Unable to verify",
                "Site locked\nNo access",
                "55.25 °F",
                "-1,? °F",
                "E1, E1",
                "e2, e4,",
                "F1",
                "Quick fuse",
                "Quantity 2,",
                "r-410a",
                "Recovered 0 lb",
                "Charged -3.000 lb",
            )) {
            assertTrue(part, text.contains(part))
        }
        for (part in listOf("hidden", "root_cause", "removePart", "pendingCode", "_editRequest")) {
            assertFalse(part, text.contains(part))
        }
    }

    @Test
    fun removedReadingAndUnselectedEvidenceStayOut() {
        val fields =
            mutableMapOf(
                "result" to "restored",
                "restored" to "Ran twice",
                "unverified" to "No access",
                "previousAfter" to "63",
                "after" to "",
                "_key" to "secret",
            )
        val text = editSummary(fields, source)
        assertTrue(text.contains("Ran twice"))
        for (part in listOf("No access", "63", "55.25")) assertFalse(text.contains(part))
        fields["result"] = "_key"
        val invalid = editSummary(fields)
        for (part in listOf("Ran twice", "No access", "_key", "secret")) assertFalse(
            invalid.contains(part)
        )
        fields["after"] = "0,"
        assertTrue(editSummary(fields).contains("0,"))
    }

    @Test
    fun savedComparisonUsesOnlySavedDetailsAndOwnReading() {
        val report =
            json(
                    """{
            "id":"hidden report", "session_id":"hidden session", "fsm_summary":"hidden office",
            "team_note":"hidden review", "root_cause":"Bad relay", "action":"Changed relay", "service_result":"restored",
            "fault_codes":["F12","E7"], "parts_used":[{"id":"hidden part","part_number":"RY","description":"Relay","quantity":1.5}],
            "refrigerant":[{"refrigerant":"R22","charged_lb":0.25,"recovered_lb":0}]
        }"""
                )
                .put("notes", source.line(61.5) + "\nVerification: Cycled twice\nTeam only")
        val edits =
            reportEditFields(report, source) +
                mapOf("after" to "63,00", "restored" to "Local check")
        val local = editSummary(edits, source)
        val saved = savedReportSummary(report, source)
        assertTrue(local.contains("63,00 °F"))
        assertFalse(local.contains("61.5"))
        for (part in
            listOf(
                "Saved report",
                "Bad relay",
                "Changed relay",
                "Repaired and checked",
                "61.5 °F",
                "Cycled twice",
                "Team only",
                "F12, E7",
                "RY",
                "Relay",
                "Quantity 1.5",
                "R22",
                "Charged 0.25 lb",
                "Recovered 0 lb",
            )) {
            assertTrue(part, saved.contains(part))
        }
        for (part in listOf("hidden", "63,00", "Local check", "Unsaved")) assertFalse(
            saved.contains(part)
        )
        assertFalse(customerReport(report, source).contains("Team only"))
    }

    @Test
    fun unmatchedReadingRemainsVerbatimWithoutClaimingRestoration() {
        val notes = source.line(65.0) + "\nVerification: Checked\nRemarks"
        val saved = savedReportSummary(obj("notes" to notes, "service_result" to "restored"))
        assertTrue(saved.contains(notes))
        assertFalse(saved.contains("Repaired and checked"))
        assertTrue(
            savedReportSummary(obj("notes" to "Verification: Earlier check"))
                .contains("Earlier check")
        )
    }
}
