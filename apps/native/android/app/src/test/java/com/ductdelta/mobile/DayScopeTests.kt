package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class DayScopeTests {
    private val team = "/jobs?assigned=anyone&view=day&include=details&limit=50"
    private val mine =
        obj(
            "id" to "mine",
            "version" to 1,
            "status" to "in_progress",
            "assigned_to" to "tech",
            "asset_id" to "unit",
            "session" to obj("id" to "visit", "job_id" to "mine", "status" to "active"),
        )
    private val other =
        obj("id" to "other", "version" to 1, "status" to "open", "assigned_to" to "someone")
    private var assigned = ""
    private var record = obj()

    private suspend fun Workspace.refreshDay(path: String = "", append: Boolean = false) {
        readDay(assigned, record, append, path) { scope, list ->
            assigned = scope
            record = list
        }
    }

    private fun page(vararg jobs: Record) = obj("items" to JSONArray(jobs.toList()))

    @Test
    fun firstDayUsesPersonalAccessAndLosesThePreviewAfterRefusal() = runBlocking {
        val api = ServiceStub()
        val work = api.restore(role = "lead")
        work.store(team, page(other))
        assertNull(work.savedPersonalDay())
        work.store(dayPath, page(mine))
        val saved = requireNotNull(work.savedPersonalDay())
        assertTrue(saved.flag("saved"))
        assertEquals(listOf("mine"), saved.rows("items").map { it.id })
        api.request = { path, _ ->
            assertEquals(dayPath, path)
            throw ServiceError(403, "No access")
        }
        record = saved
        val refused =
            runCatching { work.recheckPersonalDay(saved, { true }) { record = it } }
                .exceptionOrNull()
        assertEquals(403, (refused as ServiceError).status)
        assertFalse(record.has("items"))
        assertNull(work.savedPersonalDay())
    }

    @Test
    fun staleDayCannotReplaceTheOpenJobButAnEmptyDayCanReplaceAPreview() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store(dayPath, page(mine))
        val saved = requireNotNull(work.savedPersonalDay())
        var showing = true
        api.request = { _, _ ->
            showing = false
            page()
        }
        work.recheckPersonalDay(saved, { showing }) { fail("Day is no longer visible") }
        record = saved
        work.recheckPersonalDay(saved, { true }) { record = it }
        assertTrue(record.has("items"))
        assertTrue(record.rows("items").isEmpty())
        assertFalse(record.flag("saved"))
        assertNull(work.savedPersonalDay())
    }

    @Test
    fun returningToMyWorkCannotMaskAnEmptyRefreshOrKeepItsShortcut() = runBlocking {
        val api = ServiceStub()
        val work = api.restore(role = "lead")
        val reads = mutableListOf<String>()
        api.request = { path, _ ->
            reads.add(path)
            if (path == team) page(other, mine)
            else if (reads.size == 3) {
                assertEquals("me", assigned)
                assertTrue(record.rows("items").isEmpty())
                page(mine)
            } else page()
        }
        work.refreshDay(team)
        assertEquals("anyone", assigned)
        work.refreshDay()
        assertEquals(listOf("other", "mine"), record.rows("items").map { it.id })
        work.refreshDay(dayPath)
        assertEquals("mine", chooseDayJob(record.rows("items"), "tech", emptyList())?.id)
        work.refreshDay()
        assertEquals(listOf(team, team, dayPath, dayPath), reads)
        assertTrue(record.rows("items").isEmpty())
        assertNull(chooseDayJob(record.rows("items"), "tech", emptyList()))
    }

    @Test
    fun moreRechecksPriorAssignmentsAndNeverReusesAnotherScopesCursor() = runBlocking {
        val api = ServiceStub()
        val work = api.restore(role = "admin")
        api.request = { path, _ ->
            when (path) {
                team -> page(other).put("next_cursor", "next+page")
                "$team&cursor=next%2Bpage" ->
                    page(mine, other.adding(obj("version" to 2))).put("next_cursor", "later")
                else -> {
                    assertEquals(dayPath, path)
                    page(mine).put("next_cursor", "personal")
                }
            }
        }
        work.refreshDay(team)
        work.refreshDay(append = true)
        assertEquals(listOf("other", "mine"), record.rows("items").map { it.id })
        assertEquals(2, record.rows("items").first().int("version"))
        assertEquals("later", record.str("next_cursor"))
        work.refreshDay(dayPath)
        assertEquals(listOf("mine"), record.rows("items").map { it.id })
        assertEquals("personal", record.str("next_cursor"))
        assertEquals("me", assigned)
    }

    @Test
    fun anUncachedPageKeepsItsCursorButDropsAReassignedVisit() = runBlocking {
        val api = ServiceStub()
        val work = api.restore(role = "lead")
        api.request = { _, _ -> page(mine).put("next_cursor", "second") }
        work.refreshDay()
        work.store("/jobs/mine", mine.adding(obj("version" to 2, "assigned_to" to "someone")))
        api.request = { _, _ -> throw IOException() }
        assertTrue(runCatching { work.refreshDay(append = true) }.isFailure)
        assertTrue(record.flag("saved"))
        assertEquals("second", record.str("next_cursor"))
        assertTrue(record.rows("items").isEmpty())
        api.request = { path, _ ->
            assertEquals("$dayPath&cursor=second", path)
            page(mine.adding(obj("id" to "next", "status" to "open", "session" to obj())))
        }
        work.refreshDay(append = true)
        assertEquals(listOf("next"), record.rows("items").map { it.id })
        assertTrue(record.str("next_cursor").isEmpty())
    }

    @Test
    fun refusedTeamAndStaleScopeCannotExposeSavedJobsOffline() = runBlocking {
        val api = ServiceStub()
        val work = api.restore(role = "lead")
        work.store(dayPath, page(mine))
        work.store(team, page(other))
        work.refreshDay(team)
        assertTrue(record.flag("saved"))
        assertEquals(listOf("other"), record.rows("items").map { it.id })
        api.request = { _, _ -> throw ServiceError(403, "Access denied") }
        assertEquals(
            403,
            (runCatching { work.refreshDay() }.exceptionOrNull() as ServiceError).status,
        )
        assertEquals(0, record.length())
        api.request = { _, _ -> throw IOException() }
        assertTrue(runCatching { work.refreshDay() }.isFailure)
        assertEquals(0, record.length())
        record = page(other).put("next_cursor", "private")
        api.restore().refreshDay()
        assertEquals("me", assigned)
        assertTrue(record.flag("saved"))
        assertEquals(listOf("mine"), record.rows("items").map { it.id })
    }
}
