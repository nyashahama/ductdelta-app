package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class RepairSectionsTests {
    @Test
    fun savedCodesAndRemovedRowsSummarizeTheActiveFieldsOnly() {
        val draft =
            mapOf(
                "codes" to "E1, E1",
                "pendingCode" to "e2",
                "parts" to "2",
                "part0" to "Old",
                "removePart0" to "yes",
                "part1" to "XB-28",
                "qty1" to "2",
                "gas" to "1",
                "type0" to "R-32",
                "notes" to "Private",
            )
        val form = RepairSections()
        assertTrue(form.open(RepairSection.CODES, draft))
        assertFalse(form.open(RepairSection.PARTS, draft))
        assertEquals("3 codes", RepairSection.CODES.summary(draft, emptyList()))
        assertEquals("2 × XB-28", RepairSection.PARTS.summary(draft, emptyList()))
        assertEquals("R-32", RepairSection.GAS.summary(draft, emptyList()))
        assertEquals(
            "Suggestions available",
            RepairSection.PARTS.summary(emptyMap(), emptyList(), suggested = true),
        )
        assertEquals(
            "1 code",
            RepairSection.CODES.summary(mapOf("codes" to "W".repeat(40)), emptyList()),
        )
    }

    @Test
    fun failedSaveReopensOnlyRelevantSectionsEvenAfterManualCollapse() {
        val warnings =
            listOf(
                ReportWarning("qty2", "Missing"),
                ReportWarning("desc2", "Long"),
                ReportWarning("notes", "Check"),
            )
        val draft = mapOf("parts" to "3")
        val first = RepairSections().revealing(warnings)
        assertTrue(first.open(RepairSection.PARTS, draft))
        assertFalse(first.open(RepairSection.CODES, draft))
        assertEquals("Check 2 fields", RepairSection.PARTS.summary(draft, warnings))
        val hidden = first.toggle(RepairSection.PARTS, draft)
        assertFalse(hidden.open(RepairSection.PARTS, draft))
        assertTrue(hidden.revealing(warnings).open(RepairSection.PARTS, draft))
        assertTrue(first.revealing(emptyList()).open(RepairSection.PARTS, draft))
        for (name in listOf("charged0", "recovered3", "type5", "gas")) assertEquals(
            RepairSection.GAS,
            RepairSection.field(name),
        )
        assertEquals(RepairSection.CODES, RepairSection.field("pendingCode"))
        assertNull(RepairSection.field("removeGas4"))
        assertNull(RepairSection.field("partNumber"))
    }
}
