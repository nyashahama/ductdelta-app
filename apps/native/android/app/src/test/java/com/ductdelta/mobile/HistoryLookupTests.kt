package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class HistoryLookupTests {
    private fun job(id: String, date: String, assigned: String = "tech") =
        obj(
            "id" to id,
            "version" to 1,
            "assigned_to" to assigned,
            "status" to "closed",
            "closed_at" to date,
            "reported_fault" to "Noise",
        )

    @Test
    fun slowTeamHistoryUsesSavedJobsThenHonorsLiveEmptyAndRefusal() = runBlocking {
        val api = ServiceStub()
        val work = api.restore("tech", "lead")
        val jobs =
            listOf(
                job("mine", "2026-07-03T06:00:00Z"),
                job("team", "2026-07-03T07:00:00Z", "other"),
                job("active", "").put("status", "open"),
            )
        work.store(teamDayPath, obj("items" to JSONArray(jobs)))
        val me = work.jobLookup("", "me", 0, history = true)
        assertTrue(me.valid)
        assertEquals(historyPath, me.path)
        val team = work.jobLookup("", "anyone", 1, history = true)
        assertTrue(ReadFilter(team.path).team)
        assertEquals("history", ReadFilter(team.path).view)
        var saved = emptyList<String>()
        api.request = { path, _ ->
            assertEquals(team.path, path)
            delay(130)
            obj("items" to JSONArray())
        }
        val live =
            work.lookupJobs(team, previewAfter = 0) { page ->
                assertTrue(page.flag("saved"))
                saved = work.lookupRows(team, page).map { it.id }
            }
        assertEquals(listOf("team", "mine"), saved)
        assertFalse(live.flag("saved"))
        assertTrue(work.lookupRows(team, live).isEmpty())
        api.request = { _, _ -> throw ServiceError(403, "Access changed") }
        assertEquals(
            403,
            (runCatching { work.lookupJobs(team) {} }.exceptionOrNull() as ServiceError).status,
        )
        api.request = { _, _ ->
            delay(75)
            throw IOException()
        }
        assertTrue(
            runCatching { work.lookupJobs(team, previewAfter = 0) { fail() } }.exceptionOrNull()
                is IOException
        )
        val personal = work.lookupJobs(me) {}
        assertEquals(listOf("mine"), work.lookupRows(me, personal).map { it.id })
    }

    @Test
    fun savedHistoryUsesOpeningFallbackAndPreciseClosingInstants() {
        val work = ServiceStub().restore()
        val jobs =
            listOf(
                job("z", "2026-07-02T00:00:00Z"),
                job("a", "2026-07-02T00:00:00.950Z"),
                job("back", "").put("opened_at", "2026-07-03T00:00:00Z"),
                job("earlier", "2026-07-02T00:30:00+01:00"),
            )
        work.store(historyPath, obj("items" to JSONArray(jobs)))
        assertEquals(
            listOf("back", "a", "z", "earlier"),
            work.cached(historyPath).rows("items").map { it.id },
        )
        val key = work.jobLookup("", "anyone", 0, history = true)
        assertEquals("me", key.scope)
        assertEquals(historyPath, key.path)
    }

    @Test
    fun selectingHistoryRequiresTheDisplayedReportAndAnAvailableCopyWhenOffline() {
        val work = ServiceStub().restore()
        val old = job("j", "2026-07-02T00:00:00Z").put("asset_id", "u").put("fix_record_id", "f")
        work.store("/jobs/j", old)
        assertEquals(Route(Page.REPORT, "f", "j"), work.historyTarget(old, false))
        assertEquals(Route(Page.JOB, "j"), work.historyTarget(old, true))
        work.store(
            "/fix-records/f",
            obj("id" to "f", "job_id" to "j", "asset_id" to "u", "version" to 1),
        )
        assertEquals(Route(Page.REPORT, "f", "j"), work.historyTarget(old, true))
        work.store("/jobs/j", old.adding(obj("version" to 2, "fix_record_id" to "new")))
        assertEquals(Route(Page.JOB, "j"), work.historyTarget(old, false))
    }

    @Test
    fun pagingKeepsPreviousRowsAndDiscardsReopenedJobs() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val key = work.jobLookup("", "me", 0, history = true)
        val one = job("one", "2026-07-02T00:00:00Z")
        val two = job("two", "2026-07-01T00:00:00Z")
        val three = job("three", "2026-06-30T00:00:00Z")
        val first = obj("items" to JSONArray(listOf(one, two)), "next_cursor" to "more+")
        work.store(historyPath, first)
        assertTrue(runCatching { work.appendJobs(key, first) }.exceptionOrNull() is ServiceError)
        api.request = { path, _ ->
            assertEquals("more+", ReadFilter(path).cursor)
            work.store("/jobs/one", one.adding(obj("version" to 2, "status" to "open")))
            obj("items" to JSONArray(listOf(two, three)))
        }
        val all = work.appendJobs(key, first)
        assertEquals(listOf("two", "three"), work.lookupRows(key, all).map { it.id })
        assertEquals("", all.str("next_cursor"))
    }
}
