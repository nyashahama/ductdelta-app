package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class ReportActionTests {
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
}
