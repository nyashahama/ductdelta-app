package com.ductdelta.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DraftSaveWindowTests {
    @Test
    fun pausesSaveTheLatestEditAndRapidInputCannotKeepPostponingTheWrite() {
        val window = DraftSaveWindow()
        assertEquals(1_250L, window.edit(1_000))
        assertEquals(1_350L, window.edit(1_100))
        assertNull(window.edit(1_100))
        for (now in 1_200L..2_700L step 100) assertEquals(now + 250, window.edit(now))
        assertEquals(3_000L, window.edit(2_800))
        assertNull(window.edit(2_801))
        assertNull(window.edit(3_000))
        assertNull(window.edit(3_001))
    }

    @Test
    fun aBusyUiMustNotCancelAnOverdueSave() {
        val window = DraftSaveWindow()
        assertEquals(260L, window.edit(10))
        assertNull(window.edit(261))
    }

    @Test
    fun clearingOrSavingStartsANewWindowEvenAfterAWriteFailure() {
        val window = DraftSaveWindow()
        for (now in 0L..1_800L step 100) window.edit(now)
        assertNull(window.edit(1_810))
        window.reset()
        assertEquals(2_070L, window.edit(1_820))
        window.reset()
        assertEquals(4_250L, window.edit(4_000))
    }
}
