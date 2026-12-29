package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class ReportActionTests {
    @Test
    fun finalReviewKeepsWarningsFirstAndPrivateDetailsOut() {
        val fields = mapOf(
            "root_cause" to "Loose\nconnector", "action" to "🔧".repeat(120),
            "notes" to "internal", "result" to "unverified", "restored" to "stale", "unverified" to "No access",
        )
        val summary = repairReview(fields, "Safety warning")
        assertTrue(summary.startsWith("Safety warning\n\n"))
        assertTrue(summary.contains("Loose connector"))
        assertTrue(summary.contains("…"))
        assertTrue(summary.contains(ReportStrings.unverified))
        assertTrue(summary.contains("No access"))
        assertFalse(summary.contains("internal"))
        assertFalse(summary.contains("stale"))
        assertEquals("Check", repairReview(emptyMap(), "Check"))
        assertTrue(repairReview(mapOf("result" to "restored"), "Check").contains(ReportStrings.restored))
    }

    val data = obj("id" to "job", "asset_id" to "unit", "version" to 6)
    val edit = Route(Page.EDIT, "job", "unit", 6)
    val repair = Route(Page.REPAIR, "job", "unit", 6)

    @Test
    fun hideForChangedOrUnavailableReport() {
        for (route in
            listOf(
                Route(Page.REPORT, "job", "unit", 6),
                Route(Page.EDIT, "old", "unit", 6),
                Route(Page.EDIT, "job", "other", 6),
                Route(Page.EDIT, "job", "unit", 5),
                Route(Page.REPAIR, "job", "", 6),
                Route(Page.DAY),
            )) {
            assertEquals(ReportAction.HIDDEN, reportAction(route, data, true, "", true, 0))
        }
        assertEquals(ReportAction.HIDDEN, reportAction(repair, data, false, "", false, 0))
        assertEquals(ReportAction.HIDDEN, reportAction(edit, data, true, "Newer report", true, 0))
    }

    @Test
    fun keepOnePrimaryActionWhileTypingAndDuringCooldown() {
        assertEquals(ReportAction.CLOSE, reportAction(repair, data, true, "", false, 0))
        assertEquals(ReportAction.DONE, reportAction(edit, data, false, "", false, 0))
        assertEquals(ReportAction.WAITING, reportAction(edit, data, false, "", true, 2))
        assertEquals(ReportAction.SAVE, reportAction(edit, data, false, "", true, 0))
    }

    @Test
    fun keepTheFullConfirmationEvenWhenTheFooterMustFitBesideTheKeyboard() {
        val live = RepairPrompt(data, false, false, false, false)
        val offline = RepairPrompt(data, true, false, false, false)
        assertFalse(compactReport(false, 220, 220, 28))
        assertFalse(compactReport(true, 340, 460, 17))
        assertTrue(compactReport(true, 200, 480, 25))
        assertTrue(compactReport(true, 360, 275, 17))
        assertEquals("Close job", live.shortLabel)
        assertEquals("Save offline", offline.shortLabel)
        assertEquals("Save report offline", offline.label)
        assertEquals("Offline", offline.typingStatus)
        assertEquals("No saved draft", live.typingStatus)
        assertEquals(3, typingRows(3, 155, 28, 24, 40))
        assertEquals(1, typingRows(3, 155, 28, 24, 40, 60))
    }

    @Test
    fun reportActionsDistinguishDraftFromQueuedClose() {
        val saving =
            RepairPrompt(data, offline = true, saved = false, saving = true, failed = false)
        assertEquals("Saving draft…", saving.status)
        assertEquals(saving.status, saving.typingStatus)
        assertEquals("Save report offline", saving.label)
        assertTrue(saving.canKeepOpen)
        val saved = RepairPrompt(data, offline = true, saved = true, saving = false, failed = false)
        assertTrue(saved.status.contains("Nothing sent"))
        assertEquals("Saved on phone", saved.typingStatus)
        assertTrue(saved.confirmation.contains("server confirms"))
        val live =
            RepairPrompt(
                data.adding(obj("session" to obj("status" to "active"))),
                offline = false,
                saved = true,
                saving = true,
                failed = true,
            )
        assertFalse(live.canKeepOpen)
        assertEquals("Draft not saved", live.status)
        assertEquals(live.status, live.typingStatus)
        assertEquals("Confirm and close", live.label)
        assertTrue(
            emptyRepair(mapOf("_fixCount" to "0", "_evidence" to "visit", "symptom" to "   "))
        )
        assertFalse(emptyRepair(mapOf("_original" to "saved reference")))
        assertFalse(emptyRepair(mapOf("qty0" to "1.")))
    }

    @Test
    fun warnOnlyForTheCurrentVisitsSafetyDraft() {
        val key = Route(Page.VISIT, "visit", "job").draft
        val entry = obj("feedback-2" to "unsafe_suggestion", "why-2" to "Inspect PANEL_A")
        fun review(
            drafts: Record,
            offline: Boolean = false,
            status: String = "active",
        ): RepairPrompt {
            val job = obj("id" to "job", "session" to obj("id" to "visit", "status" to status))
            return RepairPrompt(job, offline, true, false, false, drafts)
        }
        val live = review(obj()).confirmation
        for (offline in listOf(false, true)) {
            for (status in listOf("active", "concluded")) {
                val prompt = review(obj(key to entry), offline, status)
                assertTrue(prompt.confirmation.contains("Your safety concern won’t be sent."))
                assertTrue(prompt.confirmation.contains("discard"))
                assertFalse(prompt.confirmation.contains("PANEL_A"))
                assertFalse(prompt.confirmation.contains("unsafe_suggestion"))
            }
        }
        assertEquals(live, review(obj(key to entry), status = "ended").confirmation)
        assertEquals(
            live,
            review(obj(Route(Page.VISIT, "other", "job").draft to entry)).confirmation,
        )
        assertEquals(
            live,
            review(obj(Route(Page.VISIT, "visit", "other").draft to entry)).confirmation,
        )
        assertEquals(live, review(obj(key to obj("note" to "unsafe_suggestion"))).confirmation)
        assertEquals(live, review(obj(key to obj("feedback-2" to "other"))).confirmation)
    }
}
