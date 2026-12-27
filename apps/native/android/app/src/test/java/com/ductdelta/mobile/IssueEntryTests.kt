package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class IssueEntryTests {
    private val reported = "Freezer temperature rising"

    @Test
    fun uneditedIssueStartsWithTheReportedText() {
        val entry = IssueEntry("  " + reported + "\n", null)
        assertEquals(reported, entry.text)
        assertEquals(reported, entry.symptom)
        assertFalse(entry.changed)
        assertFalse(entry.canRestore)
    }

    @Test
    fun clearingTheTextDoesNotSilentlyReinstateTheReport() {
        for (text in listOf("", "  \n")) {
            val entry = IssueEntry(reported, text)
            assertEquals(text, entry.text)
            assertEquals("", entry.symptom)
            assertTrue(entry.changed)
            assertTrue(entry.canRestore)
            assertFalse(entry.needsConfirmation)
        }
    }

    @Test
    fun onlyDifferentNonemptyWordsNeedConfirmation() {
        val draft = IssueEntry(reported, "  Fan stops twice \n")
        assertTrue(draft.needsConfirmation)
        assertEquals("  Fan stops twice \n", draft.text)
        assertEquals("Fan stops twice", draft.symptom)
        assertTrue(draft.canRestore)
        assertFalse(IssueEntry(reported, reported + " ").changed)
        assertFalse(IssueEntry(reported, reported).needsConfirmation)
        assertFalse(IssueEntry(" \n", "First observation").canRestore)
    }

    @Test
    fun previewAbbreviatesOnlyThePrompt() {
        val long = "frost ".repeat(320) + "on coil"
        val draft = IssueEntry(long, "Fan stopped")
        assertTrue(draft.prompt.contains("frost"))
        assertTrue(draft.prompt.endsWith("…"))
        assertEquals(long, draft.reported)
        assertEquals("Fan stopped", draft.symptom)
    }
}
