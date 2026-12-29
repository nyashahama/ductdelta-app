package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class RepairValidationTests {
    val job = obj("id" to "job", "reported_fault" to "Fan stalled")

    private fun check(form: Map<String, String>, job: Record = this.job, edit: Boolean = false) =
        RepairValidation(form, job, null, edit)

    @Test
    fun firstInvalidFieldMatchesReadingOrderAndOnlySubmittedRowsKeepWarnings() {
        val form =
            mutableMapOf(
                "parts" to "1",
                "qty0" to "1.001",
                "gas" to "1",
                "charged0" to "-1",
                "recovered0" to "0",
                "type0" to "R-22",
                "pendingCode" to "ß".repeat(21),
                "notes" to "🧊".repeat(4001),
            )
        val first = check(form).warnings
        assertEquals(
            listOf(
                "root_cause",
                "action",
                "result",
                "pendingCode",
                "part0",
                "qty0",
                "charged0",
                "notes",
            ),
            first.map { it.field },
        )
        assertEquals("symptom", check(form, obj()).warnings.first().field)
        form["root_cause"] = "Fuse"
        form["result"] = "restored"
        form["pendingCode"] = "e7"
        form["charged0"] = "0,5"
        form["notes"] = "Checked"
        form["parts"] = "2"
        val next = check(form)
        assertEquals(listOf("action", "part0", "qty0"), next.updating(first).map { it.field })
        assertEquals(
            listOf("action", "restored", "part0", "qty0", "part1", "qty1"),
            next.warnings.map { it.field },
        )
    }

    @Test
    fun measurementAndChangedResultRequireAttainableCorrections() {
        val before = obj("service_result" to "unverified", "notes" to "Verification: Room locked")
        val form =
            mutableMapOf(
                "root_cause" to "Fuse",
                "action" to "Replaced fuse",
                "result" to "restored",
                "restored" to "ROOM locked",
                "after" to "3",
            )
        assertEquals(
            listOf("after", "restored"),
            check(form, before, true).warnings.map { it.field },
        )
        form["after"] = ""
        form["restored"] = "Test failed"
        assertEquals(listOf("restored"), check(form).warnings.map { it.field })
        form["restored"] = "Fan started"
        form["notes"] = "Team only"
        assertEquals("Verification: Fan started\nTeam only", check(form).notes)
        assertTrue(check(form).warnings.isEmpty())
        form["notes"] = "🧊".repeat(3999)
        assertEquals(listOf("notes"), check(form).warnings.map { it.field })
    }

    @Test
    fun onlySubmittedTextCountsAndLimitsUseUnicodeScalars() {
        val form =
            mapOf(
                "root_cause" to "🧊".repeat(2000),
                "action" to "Replaced",
                "result" to "unverified",
                "restored" to "hidden\u0000",
                "unverified" to "Site locked",
            )
        assertTrue(check(form).warnings.isEmpty())
        for (key in listOf("symptom", "root_cause", "action", "unverified", "notes")) assertEquals(
            listOf(key),
            check(form + (key to "Bad\u0000data")).warnings.map { it.field },
        )
    }
}
