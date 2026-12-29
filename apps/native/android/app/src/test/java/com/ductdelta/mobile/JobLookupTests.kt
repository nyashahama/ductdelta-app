package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.*
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class JobLookupTests {
    @Test
    fun narrowFullSavedDirectoryThenClearAndFindAnUnsentSite() = runBlocking {
        val work = ServiceStub().restore()
        val rows =
            (0 until 2500).map { n ->
                obj(
                    "id" to "job-$n",
                    "assigned_to" to if (n == 24) "other" else "tech",
                    "version" to 1,
                    "status" to "open",
                    "reported_fault" to "Fan rattling $n",
                )
            }
        work.store(dayPath, obj("items" to JSONArray(rows)))
        val broad = work.jobLookup("Fan", "anyone", 0)
        assertFalse(ReadFilter(broad.path).team)
        val page = work.lookupJobs(broad, pause = 0) {}
        assertEquals(50, page.rows("items").size)
        assertEquals("saved-50", page.str("next_cursor"))
        val narrow = work.jobLookup(" Fan rattling 1787 ", "me", 0)
        val hit = work.lookupJobs(narrow, pause = 0) {}
        assertEquals(listOf("job-1787"), work.lookupRows(narrow, hit).map { it.id })
        assertTrue(work.lookupRows(work.jobLookup("", "me", 0), page).isEmpty())
        assertFalse(work.jobLookup("x".repeat(202), "me", 0).valid)
        val id = uuid7()
        work.queueNewJob(mapOf("site" to "Oak Tavern", "fault" to "Leaks"), id)
        val site = work.jobLookup("Oak Tavern", "me", 0)
        val saved = work.lookupJobs(site, pause = 0) {}
        assertEquals(listOf(id), work.lookupRows(site, saved).map { it.id })
        assertTrue(work.lookupRows(site, obj()).isEmpty())
    }

    @Test
    fun savedPreviewGivesWayToLiveEmptyAndStopsAfterRefusal() = runBlocking {
        val service = ServiceStub()
        val work = service.restore("tech", "lead")
        val key = work.jobLookup("Noise", "anyone", 0)
        assertTrue(ReadFilter(key.path).team)
        work.store(
            dayPath,
            obj(
                "items" to
                    JSONArray(
                        listOf(
                            obj(
                                "id" to "job",
                                "assigned_to" to "tech",
                                "version" to 1,
                                "status" to "open",
                                "reported_fault" to "Noise",
                            )
                        )
                    )
            ),
        )
        service.request = { _, _ ->
            delay(160)
            obj("items" to JSONArray())
        }
        var preview = emptyList<String>()
        val current =
            work.lookupJobs(key, pause = 0, previewAfter = 0) {
                preview = it.rows("items").map { item -> item.id }
            }
        assertEquals(listOf("job"), preview)
        assertTrue(current.rows("items").isEmpty())
        assertFalse(current.flag("saved"))
        service.request = { _, _ -> throw ServiceError(403, "Denied") }
        try {
            work.lookupJobs(key, pause = 0) {}
            fail()
        } catch (error: ServiceError) {
            assertEquals(403, error.status)
        }
        service.request = { _, _ ->
            delay(80)
            throw IOException()
        }
        try {
            work.lookupJobs(work.jobLookup("NOISE", "anyone", 1), pause = 0, previewAfter = 0) {
                fail()
            }
            fail()
        } catch (_: IOException) {}
    }

    @Test
    fun aRetryOfTheSameQueryHasADifferentKeyWithoutChangingTheNetworkRequest() {
        val work = ServiceStub().restore()
        val first = work.jobLookup("Fan", "me", 1)
        val second = work.jobLookup("Fan", "me", 2)
        assertNotEquals(first, second)
        assertEquals(first.path, second.path)
        assertFalse(first.path.contains("attempt"))
    }

    @Test
    fun cancellationBeforeSettleDoesNotIssueARequest() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val key = work.jobLookup("Fan", "me", 0)
        service.request = { _, _ ->
            fail()
            obj()
        }
        val pending =
            launch(start = CoroutineStart.UNDISPATCHED) { work.lookupJobs(key) { fail() } }
        pending.cancelAndJoin()
    }
}
