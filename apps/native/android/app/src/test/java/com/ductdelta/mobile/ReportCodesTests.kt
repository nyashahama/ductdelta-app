package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class ReportCodesTests {
    @Test
    fun promptFollowsOnlyAddedCodes() {
        val draft = ReportCodes(mapOf("pendingCode" to "E1, E2"))
        assertEquals("Code on display", draft.entryLabel)
        assertEquals("Next code", ReportCodes(draft.add()).entryLabel)
        assertEquals("Code on display", ReportCodes(mapOf("codes" to ", , ")).entryLabel)
    }

    @Test
    fun explainAnOverlongCodeAfterChangingCase() {
        val code = "r".repeat(39) + "ß"
        val entry = ReportCodes(mapOf("pendingCode" to code))
        assertTrue(entry.warning?.contains("uppercase") == true)
        assertTrue(entry.add().isEmpty())
        assertNull(ReportCodes(mapOf("pendingCode" to code.drop(1))).warning)
    }

    @Test
    fun saveIncludesLastInputAndMatchesAddEvenWithPastedCodes() {
        val draft =
            mapOf("codes" to " e1, , E2, ", "pendingCode" to " e2, e3, E3, e4 ", "notes" to "Keep")
        val entry = ReportCodes(draft)
        assertEquals(listOf("E1", "E2"), entry.codes)
        assertEquals(listOf("E1", "E2", "E3", "E4"), entry.values)
        assertTrue(entry.canAdd)
        assertEquals(mapOf("codes" to "E1, E2, E3, E4", "pendingCode" to ""), entry.add())
        val added = ReportCodes(draft + entry.add())
        assertEquals(entry.values, added.codes)
        assertFalse(added.canAdd)
        assertTrue(added.add().isEmpty())
        assertTrue(ReportCodes(mapOf("pendingCode" to " ,  , ")).add().isEmpty())
        assertNotNull(ReportCodes(mapOf("pendingCode" to "E\u0000A")).warning)
    }

    @Test
    fun removeOnlyTheSelectedDuplicateAndKeepTyping() {
        val draft = mapOf("codes" to "E7, E8, E7", "pendingCode" to " e9 ")
        val entry = ReportCodes(draft)
        assertEquals(mapOf("codes" to "E8, E7"), entry.remove(0))
        assertEquals(mapOf("codes" to "E7, E8"), entry.remove(2))
        assertTrue(entry.remove(-1).isEmpty())
        assertTrue(entry.remove(3).isEmpty())
        val remaining = ReportCodes(draft + entry.remove(2))
        assertEquals(listOf("E7", "E8", "E9"), remaining.values)
    }

    @Test
    fun limitCountsTheUppercaseCodePointsAndLeavesInvalidInputForCorrection() {
        val full = "🌡".repeat(40)
        assertNull(ReportCodes(mapOf("pendingCode" to full)).warning)
        assertNull(ReportCodes(mapOf("pendingCode" to "E".repeat(38) + "ß")).warning)
        for (draft in
            listOf(
                mapOf("codes" to full + "x"),
                mapOf("pendingCode" to "E".repeat(39) + "ß"),
                mapOf("pendingCode" to "e\u0301".repeat(21)),
            )) {
            val entry = ReportCodes(draft)
            assertTrue(entry.warning?.contains("40") == true)
            assertFalse(entry.canAdd)
            assertTrue(entry.add().isEmpty())
        }
    }

    @Test
    fun countLimitAppliesAfterDeduplicatingOnlyNewInput() {
        val full = (0 until 20).joinToString(", ") { "E$it" }
        val duplicate = ReportCodes(mapOf("codes" to full, "pendingCode" to " e9 "))
        assertNull(duplicate.warning)
        assertEquals(20, duplicate.values.size)
        assertEquals("", duplicate.add()["pendingCode"])
        val draft = mapOf("codes" to full, "pendingCode" to "e20")
        val overflow = ReportCodes(draft)
        assertTrue(overflow.warning?.contains("20") == true)
        assertTrue(overflow.add().isEmpty())
        val corrected = ReportCodes(draft + overflow.remove(0))
        assertNull(corrected.warning)
        assertEquals("E20", corrected.values.last())
        assertEquals(20, corrected.values.size)
    }
}
