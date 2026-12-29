package com.ductdelta.mobile

import java.time.Instant
import org.junit.Assert.*
import org.junit.Test

class ReadingDraftTests {
    private val key = Route(Page.READING, "v", "j", 2).draft
    private val fields = obj("reading" to "20.", "unit" to "degC")

    @Test
    fun onlyChangesToDigitsOrUnitRefreshTheTimeForThisKey() {
        val first = Instant.ofEpochMilli(125)
        val later = Instant.ofEpochSecond(1)
        val saved = requireNotNull(draftForSave(key, fields, obj(), first))
        assertEquals("1970-01-01T00:00:00.125Z", saved.str("_saved_at"))
        assertFalse(fields.has("_saved_at"))
        val drafts = obj(key to saved)
        for (same in
            listOf(fields, saved.adding(obj("_saved_at" to "stale", "reading" to " 20. ")))) {
            assertEquals(
                saved.str("_saved_at"),
                draftForSave(key, same, drafts, later)?.str("_saved_at"),
            )
        }
        for (edit in
            listOf(saved.adding(obj("reading" to "20.0")), saved.adding(obj("unit" to "degF")))) {
            assertEquals(
                "1970-01-01T00:00:01.000Z",
                draftForSave(key, edit, drafts, later)?.str("_saved_at"),
            )
        }
        val other = Route(Page.READING, "v", "j", 3).draft
        assertEquals(
            "1970-01-01T00:00:01.000Z",
            draftForSave(other, saved, drafts, later)?.str("_saved_at"),
        )
        assertEquals("1970-01-01T00:00:00.125Z", drafts.obj(key).str("_saved_at"))
    }

    @Test
    fun onlyExactReadingKeysGetMetadataOrClearOnBlankDigits() {
        val form = obj("reading" to "20.", "_evidence" to "prior")
        for (name in
            listOf(
                Route(Page.REPAIR, "j", "a", 2).draft,
                Route(Page.VISIT, "v", "j").draft,
                "earlier:$key",
                "$key|extra",
                Route(Page.READING, "v", "j", 0).draft,
            )) {
            assertSame(form, draftForSave(name, form, obj()))
        }
        assertNull(draftForSave(key, null, obj()))
        assertNull(draftForSave(key, obj("_saved_at" to "stale"), obj()))
        assertNull(draftForSave(key, obj("reading" to "\n", "unit" to "degC"), obj()))
        assertEquals("-", draftForSave(key, obj("reading" to "-"), obj())?.str("reading"))
    }

    @Test
    fun saveTimeStaysLocalToThisAccountAndCheckAcrossRestart() {
        val service = ServiceStub()
        val work = service.restore()
        val other = Route(Page.READING, "v", "j", 4).draft
        work.saveDraft(key, fields)
        val saved = work.drafts.obj(key).str("_saved_at")
        Instant.parse(saved)
        work.saveDraft(other, fields)
        val again = service.restore()
        assertEquals(saved, again.drafts.obj(key).str("_saved_at"))
        again.saveDraft(key, again.drafts.obj(key).adding(obj("reading" to " ")))
        assertFalse(again.drafts.has(key))
        assertEquals("20.", again.drafts.obj(other).str("reading"))
        assertTrue(again.queue.isEmpty())
        assertEquals(0, service.restore("other").drafts.length())
    }
}
