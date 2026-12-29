package com.ductdelta.mobile

import java.time.Instant
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class DayActivityTests {
    private val visit = obj("id" to "v", "job_id" to "j", "status" to "active")
    private val job =
        obj(
            "id" to "j",
            "assigned_to" to "tech",
            "version" to 2,
            "status" to "in_progress",
            "asset_id" to "a",
            "session" to visit,
        )
    private val symptom =
        obj(
            "seq" to 1,
            "kind" to "symptom",
            "id" to "first",
            "created_at" to "2026-11-01T07:30:00.120Z",
        )

    @Test
    fun detailUsesCopyTimeOnlyForTheCurrentSavedRecord() {
        val api = ServiceStub()
        val work = api.restore()
        api.storage.save(
            "credentials",
            work.profile.adding(
                obj("tenant" to obj("id" to "team", "time_zone" to "America/Los_Angeles"))
            ),
        )
        work.restore()
        val fetched =
            obj(
                "id" to "a",
                "job_id" to "j",
                "_saved_at" to "2026-11-01T07:30:00.120Z",
                "confirmed_at" to "2025-01-02T12:00:00Z",
            )
        val midnight = Instant.parse("2026-11-02T08:00:00Z")
        for ((page, title) in
            listOf(
                Page.JOB to "Saved job",
                Page.REPORT to "Saved report",
                Page.UNIT to "Saved unit",
                Page.VISIT to "Saved visit",
                Page.LOG to "Saved log",
            )) {
            val route = Route(page, "a", "j")
            val saved = route.markSaved(fetched)
            assertTrue(work.savedDetail(route, fetched).isEmpty())
            assertTrue(
                work.savedDetail(route, saved, midnight).startsWith("$title · 1 Nov 2026, 00:30 ")
            )
            assertTrue(
                work
                    .savedDetail(route, saved, midnight.minusSeconds(1))
                    .startsWith("$title · 00:30 ")
            )
            assertEquals(title, work.savedDetail(route, saved.adding(obj("_saved_at" to "bad"))))
            assertTrue(work.savedDetail(Route(page, "other"), saved).isEmpty())
            assertTrue(work.savedDetail(route, saved.adding(obj("pending" to true))).isEmpty())
            assertTrue(work.savedDetail(Route(Page.EDIT, "a"), saved).isEmpty())
        }
        assertFalse(Route(Page.VISIT, "a", "other").markSaved(fetched).flag("saved"))
        assertFalse(Route(Page.READING, "a", "j").markSaved(fetched).flag("saved"))
    }

    @Test
    fun companyMidnightAfterA25HourDay() {
        val api = ServiceStub()
        val work = api.restore()
        api.storage.save(
            "credentials",
            work.profile.adding(
                obj("tenant" to obj("id" to "team", "time_zone" to "America/Los_Angeles"))
            ),
        )
        work.restore()
        val resume =
            requireNotNull(
                work.dayResume(job, visit.adding(obj("events" to JSONArray().put(symptom))), "")
            )
        val midnight = Instant.parse("2026-11-02T08:00:00Z")
        assertTrue(work.daySavedTime(resume, midnight.minusSeconds(1)).startsWith("00:30 "))
        assertTrue(work.daySavedTime(resume, midnight).startsWith("1 Nov 2026, 00:30 "))
    }

    @Test
    fun onlyThisVisitsNewerQueuedObservationsAndPhotosCount() {
        val api = ServiceStub()
        val work = api.restore()
        api.storage.save(
            "credentials",
            work.profile.adding(obj("tenant" to obj("id" to "team", "time_zone" to "Unknown/Zone"))),
        )
        work.restore()
        val snapshot =
            visit.adding(
                obj(
                    "events" to
                        JSONArray()
                            .put(symptom.adding(obj("client_created_at" to "2026-11-01T09:55:00Z")))
                )
            )
        val now = Instant.parse("2026-11-01T10:00:00Z")
        fun queued(id: String, kind: String, at: String): Record {
            val row = event(id, kind, obj())
            return row.adding(obj("body" to row.obj("body").adding(obj("client_created_at" to at))))
        }
        fun saved() = work.daySavedTime(requireNotNull(work.dayResume(job, snapshot, "")), now)
        work.enqueue(
            listOf(
                queued("other", "note", "2026-11-01T09:50:00Z"),
                queued("v", "note", "2026-11-01T07:20:00Z"),
            )
        )
        assertEquals("07:30 UTC", saved())
        work.enqueue(listOf(queued("v", "note", "2026-11-01T01:55:00-07:00")))
        assertEquals("08:55 UTC", saved())
        work.enqueue(listOf(queued("v", "photo", "2026-11-01T01:05:00-08:00")))
        assertEquals("09:05 UTC", saved())
    }

    @Test
    fun onlyANewerReadingForTheCurrentCheckCounts() {
        val ref = obj("source" to "page", "id" to "p", "claim" to "Test", "verified" to true)
        val card =
            obj(
                "kind" to "test",
                "title" to "Check",
                "instruction" to "Measure voltage",
                "citations" to JSONArray().put(ref),
                "expected" to obj("unit" to "VAC", "value" to 24),
            )
        val validation =
            obj("evidence_reviewed" to true, "unverified_claims" to false, "escalation" to false)
        val payload =
            obj("step_number" to 1, "for_seq" to 1, "card" to card, "validation" to validation)
        val step =
            obj(
                "kind" to "step_card",
                "seq" to 2,
                "created_at" to "2026-11-01T08:00:00Z",
                "payload" to payload,
            )
        val snapshot = visit.adding(obj("events" to JSONArray().put(symptom).put(step)))
        val draft = obj("reading" to "22", "_saved_at" to "2026-11-01T08:10:00Z")
        val key = Route(Page.READING, "v", "j", 2).draft
        assertEquals(
            Instant.parse(draft.str("_saved_at")),
            dayActivity(snapshot, obj(key to draft)),
        )
        val photo =
            change(
                "v",
                "/sessions/v/events",
                obj("id" to "pic", "kind" to "photo", "client_created_at" to "2026-11-01T08:15:00Z"),
            )
        assertEquals(
            Instant.parse("2026-11-01T08:15:00Z"),
            dayActivity(sessionView(snapshot, listOf(photo)), obj(key to draft)),
        )
        for (other in
            listOf(
                obj(Route(Page.READING, "v", "j", 1).draft to draft),
                obj(Route(Page.READING, "other", "j", 2).draft to draft),
                obj(key to obj("reading" to "22")),
                obj(key to draft.adding(obj("reading" to ""))),
                obj(key to draft.adding(obj("_saved_at" to "2026-11-01T07:59:00Z"))),
            )) {
            assertEquals(Instant.parse(step.str("created_at")), dayActivity(snapshot, other))
        }
    }

    @Test
    fun noTimeFromACacheRefreshOrUnstampedWork() {
        val work = ServiceStub().restore()
        val snapshot =
            visit.adding(
                obj(
                    "_saved_at" to "2026-11-01T12:00:00Z",
                    "events" to JSONArray().put(symptom.adding(obj("created_at" to "invalid"))),
                )
            )
        work.enqueue(
            listOf(change("v", "/sessions/v/events", obj("id" to "photo", "kind" to "photo")))
        )
        val resume = requireNotNull(work.dayResume(job, snapshot, ""))
        assertEquals("", work.daySavedTime(resume))
    }
}
