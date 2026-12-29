package com.ductdelta.mobile

import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class DirectEditTests {
    private val route = Route(Page.EDIT, "fix", "unit", 3)
    private val report =
        obj(
            "id" to "fix",
            "job_id" to "job",
            "asset_id" to "unit",
            "session_id" to "visit",
            "version" to 3,
            "root_cause" to "Worn belt",
            "action" to "Inspected",
            "confirmed_by" to "tech",
            "editable_until" to "2099-01-01T00:00:00Z",
        )
    private val fields = mapOf("action" to "Replaced belt", "notes" to "Retested")
    private val patch = Record(fields)

    @Test
    fun uncertainOutcomeRetainsFormAndKeyUntilExactConfirmation() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store(route.path, report)
        val keys = mutableListOf<String>()
        api.inspect = { method, key, version ->
            assertEquals("PATCH", method)
            assertEquals(3, version)
            keys.add(key)
        }
        val first = work.stageEdit(route, report, fields, patch)
        api.request = { path, body ->
            assertEquals(route.path, path)
            assertEquals("Replaced belt", body?.str("action"))
            assertEquals(2, body?.length())
            throw IOException()
        }
        try {
            work.sendEdit(first)
            fail()
        } catch (_: IOException) {}
        val restored = api.restore()
        val saved = restored.drafts.obj(route.draft)
        val draft = saved.keys().asSequence().associateWith { saved.str(it) }
        assertEquals("Replaced belt", draft["action"])
        assertTrue(restored.queue.isEmpty())
        val retry = restored.stageEdit(route, report, draft, patch)
        val updated = report.adding(patch).put("version", 4)
        api.request = { _, _ -> updated }
        assertTrue(restored.sendEdit(retry).accepted)
        assertEquals(2, keys.size)
        assertEquals(1, keys.toSet().size)
        assertNotNull(UUID.fromString(keys.first()))
        assertFalse(api.restore().drafts.has(route.draft))
        assertEquals(4, restored.cached(route.path).int("version"))
    }

    @Test
    fun editedContentGetsAFreshKeyAndOnlyTrustedCurrentIsShown() = runBlocking {
        for (wrong in listOf(false, true)) {
            val api = ServiceStub()
            val work = api.restore()
            val first = work.stageEdit(route, report, fields, patch)
            val nextPatch = mapOf("action" to "Realigned pulley")
            val next = work.stageEdit(route, report, nextPatch, Record(nextPatch))
            assertNotEquals(first.key, next.key)
            var calls = 0
            api.request = { _, body ->
                calls++
                if (body == null) throw IOException()
                val other =
                    report.adding(
                        obj(
                            "version" to 5,
                            "action" to "Another repair",
                            "session_id" to if (wrong) "other" else "visit",
                        )
                    )
                throw ServiceError(412, "Changed", current = other)
            }
            try {
                work.sendEdit(first)
                fail()
            } catch (_: Exception) {}
            assertEquals(0, calls)
            val outcome = work.sendEdit(next)
            assertFalse(outcome.accepted)
            assertEquals(if (wrong) "" else "Another repair", outcome.current.str("action"))
            assertEquals("Realigned pulley", api.restore().drafts.obj(route.draft).str("action"))
        }
    }

    @Test
    fun mismatchedResponseAndLongWaitNeverClearTheDraftOrQueueAnEdit() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        assertThrows(ServiceError::class.java) {
            work.stageEdit(
                route,
                report.adding(obj("reviewed_at" to "2026-04-05T12:00:00Z")),
                fields,
                patch,
            )
        }
        assertThrows(ServiceError::class.java) {
            work.stageEdit(route, report.adding(obj("saved" to true)), fields, patch)
        }
        val edit = work.stageEdit(route, report, fields, patch)
        var calls = 0
        api.request = { _, _ ->
            calls++
            if (calls == 1) throw ServiceError(429, "Wait", 4)
            report.adding(obj("version" to 4, "asset_id" to "unrelated"))
        }
        try {
            work.sendEdit(edit)
            fail()
        } catch (issue: ServiceError) {
            assertEquals(4, issue.retryAfter)
        }
        assertEquals(1, calls)
        try {
            work.sendEdit(edit)
            fail()
        } catch (_: ServiceError) {}
        assertTrue(work.queue.isEmpty())
        assertEquals("Retested", api.restore().drafts.obj(route.draft).str("notes"))
        assertEquals(0, work.cached(route.path).length())
    }

    @Test
    fun rightRevisionWithOldWorkDoesNotRetireTheEdit() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store(route.path, report)
        val first = work.stageEdit(route, report, fields, patch)
        api.request = { _, _ -> report.adding(obj("version" to 4, "notes" to "Retested")) }
        try {
            work.sendEdit(first)
            fail("The repair still says Inspected")
        } catch (issue: ServiceError) {
            assertEquals(ReportStrings.editNotConfirmed, issue.message)
        }
        val restored = api.restore()
        assertEquals(3, restored.cached(route.path).int("version"))
        assertEquals("Replaced belt", restored.drafts.obj(route.draft).str("action"))
        val retry = restored.stageEdit(route, report, fields, patch)
        assertEquals(first.key, retry.key)
        api.request = { _, _ -> report.adding(patch).put("version", 4) }
        assertTrue(restored.sendEdit(retry).accepted)
        assertFalse(restored.drafts.has(route.draft))
    }
}
