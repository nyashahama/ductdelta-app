package com.ductdelta.mobile

import java.io.IOException
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class HelpAccessTests {
    @Test
    fun leadTimesDistinguishTheTwoOccurrencesOfTheSameHour() {
        val zone = ZoneId.of("America/Chicago")
        val sent = "2026-11-01T06:25:00.123Z"
        assertEquals("1 Nov 2026 · 01:25 CDT", leadTime(sent, zone))
        assertEquals("01:25 CST", leadTime("2026-11-01T07:25:00Z", zone, sent))
    }

    @Test
    fun leadTimesKeepTheDateAcrossCompanyMidnight() {
        val zone = ZoneId.of("America/Chicago")
        val sent = "2026-07-01T23:50:00Z"
        assertEquals("23:59 CDT", leadTime("2026-07-02T04:59:00Z", zone, sent))
        assertEquals("2 Jul 2026 · 00:00 CDT", leadTime("2026-07-02T05:00:00Z", zone, sent))
        assertEquals("1 Jul 2026 · 23:50 UTC", leadTime(sent, ZoneId.of("UTC"), "?"))
        assertEquals("", leadTime("", zone, sent))
    }

    private val visit =
        obj(
            "id" to "visit",
            "job_id" to "job",
            "status" to "active",
            "equipment_at_start" to obj("id" to "unit"),
        )
    private val order =
        obj(
            "id" to "job",
            "version" to 1,
            "assigned_to" to "tech",
            "status" to "in_progress",
            "asset_id" to "unit",
            "session" to visit,
        )
    private val answer =
        obj(
            "id" to "reply",
            "session_id" to "visit",
            "job_id" to "job",
            "requested_by" to "tech",
            "status" to "answered",
            "reply" to "Confirm the label",
        )
    private val path = "/sessions/visit/help"

    @Test
    fun leavingHelpEndsTheCheckBeforeItCanWriteOrFetchTheNextRecord() = runBlocking {
        val reads = listOf("/sessions/visit", "/jobs/job", path)
        for (target in reads) {
            for (disconnect in listOf(false, true)) {
                val api = ServiceStub()
                val work = api.restore()
                var current = true
                val requested = mutableListOf<String>()
                api.request = { url, _ ->
                    requested += url
                    if (url == target) {
                        current = false
                        if (disconnect) throw IOException()
                    }
                    when (url) {
                        reads[0] -> visit
                        reads[1] -> order
                        else -> obj("active" to true, "requests" to JSONArray(listOf(answer)))
                    }
                }
                val result = runCatching { work.loadHelp("visit") { current } }
                assertTrue(result.exceptionOrNull() is CancellationException)
                assertFalse(work.offline)
                assertEquals(reads.take(reads.indexOf(target) + 1), requested)
                assertEquals(0, work.cached(target).length())
            }
        }
    }

    @Test
    fun aLateHelpCheckStillAppliesSessionRevocationAndRequiredUpdates() = runBlocking {
        for (status in listOf(401, 426)) {
            val api = ServiceStub()
            val work = api.restore()
            var current = true
            api.request = { _, _ ->
                current = false
                throw ServiceError(status, "Cannot continue")
            }
            assertTrue(runCatching { work.loadHelp("visit") { current } }.isFailure)
            assertEquals(status == 426, work.signedIn)
            assertEquals(status == 426, work.updateRequired)
        }
    }

    private suspend fun denied(work: Workspace) {
        assertTrue(
            "Unexpected access to visit help",
            runCatching { work.loadHelp("visit") }.exceptionOrNull() is IOException,
        )
    }

    @Test
    fun offlineDraftNeedsBothParentsButNoPreviousQuestions() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        work.store("/sessions/visit", visit)
        denied(work)
        work.store("/jobs/job", order)
        val form = work.loadHelp("visit")
        assertTrue(form.flag("saved"))
        assertFalse(form.flag("active"))
        assertTrue(form.rows("requests").isEmpty() && form.rows("recipients").isEmpty())
        assertEquals(0, work.cached(path).length())
        denied(service.restore("other"))
    }

    @Test
    fun parentChangesAndPendingEndBlockHelpEvenForALead() = runBlocking {
        val service = ServiceStub()
        val work = service.restore(role = "lead")
        work.store("/sessions/visit", visit)
        work.store("/jobs/job", order)
        for (action in listOf("close", "abandon")) {
            work.enqueue(listOf(change("visit", "/sessions/visit/$action", obj())))
            denied(work)
            work.discard("visit")
        }
        for (update in
            listOf(
                obj("assigned_to" to "someone"),
                obj("asset_id" to "replacement"),
                obj("tenant_id" to "other"),
                obj("session" to visit.adding(obj("id" to "replacement"))),
                obj("status" to "closed"),
            )) {
            service.request = { url, _ ->
                if (url == "/sessions/visit") visit
                else {
                    assertEquals("/jobs/job", url)
                    order.adding(update)
                }
            }
            denied(work)
        }
    }

    @Test
    fun connectionLostWhileFetchingHistoryPreservesOnlyVerifiedReplies() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val old =
            listOf(
                answer,
                answer.adding(obj("job_id" to "other")),
                answer.adding(obj("requested_by" to "other")),
                answer.adding(obj("tenant_id" to "other")),
                answer.adding(obj("status" to "acknowledged")),
            )
        work.store(
            path,
            obj("requests" to JSONArray(old), "recipients" to JSONArray().put(obj("id" to "lead"))),
        )
        service.request = { url, _ ->
            when (url) {
                "/sessions/visit" -> visit
                "/jobs/job" -> order
                else -> throw IOException()
            }
        }
        val saved = work.loadHelp("visit")
        assertTrue(saved.flag("saved") && saved.rows("recipients").isEmpty())
        assertEquals("job", saved.rows("requests").single().str("job_id"))
        work.store(path, obj())
        val draft = work.loadHelp("visit")
        assertTrue(draft.flag("saved") && draft.rows("requests").isEmpty())
    }

    @Test
    fun onlyMatchingAnswersSurviveOfflineAndRefusalLocksHistory() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        service.request = { url, body ->
            assertNull(body)
            when (url) {
                "/sessions/visit" -> visit
                "/jobs/job" -> order
                else -> {
                    assertEquals(path, url)
                    obj(
                        "active" to true,
                        "recipients" to JSONArray().put(obj("id" to "lead")),
                        "requests" to
                            JSONArray(
                                listOf(
                                    answer,
                                    answer.adding(obj("id" to "open", "status" to "sent")),
                                )
                            ),
                    )
                }
            }
        }
        val online = work.loadHelp("visit")
        assertTrue(online.flag("active"))
        assertEquals("lead", online.rows("recipients").firstOrNull()?.id)
        service.request = { _, _ -> throw IOException() }
        val saved = work.loadHelp("visit")
        assertTrue(saved.flag("saved") && saved.rows("recipients").isEmpty())
        assertEquals(listOf("reply"), saved.rows("requests").map { it.id })
        service.request = { url, _ ->
            when (url) {
                "/sessions/visit" -> visit
                "/jobs/job" -> order
                else -> throw ServiceError(403, "Denied")
            }
        }
        denied(work)
        assertEquals(0, work.cached(path).length())
        service.request = { _, _ -> throw IOException() }
        denied(service.restore())
    }

    @Test
    fun lateReassignmentAndForeignHistoryCannotEnableSending() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        for (foreign in listOf(true, false)) {
            service.request = { url, _ ->
                when (url) {
                    "/sessions/visit" -> visit
                    "/jobs/job" -> order
                    else -> {
                        if (!foreign)
                            work.store(
                                "/jobs/job",
                                order.adding(obj("version" to 2, "assigned_to" to "other")),
                            )
                        val rows =
                            if (foreign) JSONArray().put(answer.adding(obj("job_id" to "other")))
                            else JSONArray()
                        obj("active" to true, "requests" to rows)
                    }
                }
            }
            denied(work)
            assertTrue(work.cached(path).rows("requests").isEmpty())
        }
    }
}
