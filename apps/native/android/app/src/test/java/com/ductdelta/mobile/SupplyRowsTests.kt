package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class SupplyRowsTests {
    @Test
    fun reportShowsWholeAndFractionalQuantitiesWithoutLosingZero() {
        assertEquals(
            "FL-12 · Quantity 1",
            reportPart(obj("part_number" to "FL-12", "quantity" to 1.0)),
        )
        assertEquals(
            "Tube · Quantity 1.25",
            reportPart(obj("description" to "Tube", "quantity" to 1.25)),
        )
        val gas = obj("refrigerant" to "R-410A", "recovered_lb" to 0.0, "charged_lb" to 2.75)
        assertEquals("R-410A · Recovered 0 lb · Charged 2.75 lb", reportGas(gas))
    }

    @Test
    fun reportNeverTreatsMissingOrMalformedAmountsAsZero() {
        assertEquals("FL-12 · Quantity unavailable", reportPart(obj("part_number" to "FL-12")))
        val part = obj("description" to "Tube", "quantity" to true)
        assertEquals("Tube · Quantity unavailable", reportPart(part))
        val gas = obj("refrigerant" to "R-32", "charged_lb" to "3")
        assertEquals(
            "R-32 · Recovered amount unavailable · Charged amount unavailable",
            reportGas(gas),
        )
    }

    @Test
    fun suggestedPartKeepsOnlyItsNumberAndDescriptionUntilEdited() {
        val first = SupplyRows(emptyMap()).addPart()
        assertEquals(mapOf("parts" to "1", "part0" to "", "desc0" to "", "qty0" to "1"), first)
        val draft = first + mapOf("part0" to "P1", "qty0" to "2,75", "notes" to "  Keep  ")
        val proposal =
            obj(
                "part_number" to "P1",
                "description" to "Fuse",
                "quantity" to 8,
                "notes" to "Overwrite",
            )
        val addition = SupplyRows(draft).addPart(proposal)
        assertEquals(
            mapOf("parts" to "2", "part1" to "P1", "desc1" to "Fuse", "qty1" to ""),
            addition,
        )
        val reviewed = draft + addition
        assertEquals("qty1", SupplyRows(reviewed).warnings().single().field)
        val corrected = reviewed + mapOf("part1" to "P2", "qty1" to ",25")
        assertTrue(SupplyRows(corrected).warnings().isEmpty())
        assertEquals("2,75", corrected["qty0"])
        assertEquals("  Keep  ", corrected["notes"])
    }

    @Test
    fun removedEntriesFreeCapacityAndTheirErrorsNeverMoveToFreshRows() {
        var fields = emptyMap<String, String>()
        repeat(30) { fields += SupplyRows(fields).addPart() }
        repeat(5) { fields += SupplyRows(fields).addGas() }
        val full = SupplyRows(fields)
        assertTrue(full.addPart().isEmpty())
        assertTrue(full.addGas().isEmpty())
        val submitted = full.warnings()
        fields += mapOf("removePart0" to "yes", "removeGas1" to "yes", "part1" to "Breaker")
        val room = SupplyRows(fields)
        assertEquals((1..29).toList(), room.parts)
        assertEquals(listOf(0, 2, 3, 4), room.gas)
        fields += room.addPart() + room.addGas("R-410A")
        val updated = SupplyRows(fields)
        assertEquals(30, updated.parts.last())
        assertEquals(5, updated.gas.last())
        assertEquals("R-410A", fields["type5"])
        assertEquals("0", fields["charged5"])
        assertEquals("0", fields["recovered5"])
        val remaining = updated.warnings(submitted).map { it.field }
        assertEquals("part2", remaining.first())
        assertFalse("type1" in remaining)
        assertFalse("part30" in remaining)
        assertFalse("charged5" in remaining)
        assertTrue(updated.warnings().any { it.field == "part30" })
        assertEquals("charged5", updated.warnings().last().field)
    }

    @Test
    fun checksFieldSpecificAdviceAtServerLimits() {
        val fields =
            mapOf(
                "parts" to "1",
                "part0" to "🔧".repeat(60),
                "desc0" to "x".repeat(200),
                "qty0" to "99999999.99",
                "gas" to "1",
                "type0" to " r-410a ",
                "recovered0" to "999999,99",
                "charged0" to ".01",
            )
        assertTrue(SupplyRows(fields).warnings().isEmpty())
        fun check(field: String, input: String, hint: String) {
            val warning = SupplyRows(fields + (field to input)).warnings().single()
            assertEquals(field, warning.field)
            assertTrue(input, hint in warning.message)
        }
        check("part0", "  ", "part number")
        check("part0", fields.getValue("part0") + "x", "60")
        check("desc0", fields.getValue("desc0") + "x", "200")
        check("desc0", "a\u0000b", "description")
        check("qty0", "", "quantity")
        check("qty0", "-1", "0.01")
        check("qty0", "0", "0.01")
        check("qty0", "100000000", "99,999,999.99")
        check("qty0", "1e3", "decimal")
        check("type0", "Unknown", "R-410A")
        check("type0", "R" + "2".repeat(20), "R-410A")
        check("recovered0", "-1", "at least 0")
        check("recovered0", "1000000", "999,999.99")
        check("charged0", "", "amount")
        check("charged0", "1,201", "2 decimal")
        val empty = fields + mapOf("recovered0" to "0", "charged0" to "0,00")
        val issue = SupplyRows(empty).warnings()
        assertEquals("charged0", issue.single().field)
        assertTrue(SupplyRows(empty + ("recovered0" to "0,01")).warnings(issue).isEmpty())
    }

    @Test
    fun invalidCountsProtectPartialDataAndOverLimitReportsCannotPass() {
        val sparse = mapOf("parts" to "30", "removePart1" to "yes")
        val appended = sparse + SupplyRows(sparse).addPart()
        assertEquals(30, SupplyRows(appended).parts.last())
        for (input in listOf("-1", "bad", "999999999999999999999", "0")) {
            val rows =
                SupplyRows(
                    mapOf("parts" to input, "gas" to input, "part0" to "Saved", "type0" to "R22")
                )
            assertEquals(listOf("parts", "gas"), rows.warnings().map { it.field })
            assertTrue(rows.addPart().isEmpty())
            assertTrue(rows.addGas().isEmpty())
        }
        val fields = buildMap {
            put("parts", "31")
            put("gas", "6")
            repeat(31) {
                put("part$it", "P$it")
                put("qty$it", "1")
            }
            repeat(6) {
                put("type$it", "R22")
                put("charged$it", "1")
                put("recovered$it", "0")
            }
        }
        assertEquals(listOf("parts", "gas"), SupplyRows(fields).warnings().map { it.field })
        val reduced = fields + mapOf("removePart4" to "yes", "removeGas4" to "yes")
        assertTrue(SupplyRows(reduced).warnings().isEmpty())
    }
}
