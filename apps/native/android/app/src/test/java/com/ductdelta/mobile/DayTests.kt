package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class DayTests {
    private val visit = obj("id" to "v", "job_id" to "j", "status" to "active")
    private val job =
        obj(
            "id" to "j",
            "version" to 2,
            "assigned_to" to "u",
            "asset_id" to "a",
            "status" to "in_progress",
            "session" to visit,
        )

    @Test
    fun leaveSpaceAroundNewJobAndDrawOnlyAFullArrow() {
        assertTrue(compactTabLabels(320f))
        assertTrue(compactTabLabels(360f))
        assertTrue(compactTabLabels(387f))
        assertFalse(compactTabLabels(388f))
        assertFalse(compactTabLabels(520f))
        assertFalse(showDayArrow(0f))
        assertFalse(showDayArrow(33f))
        assertTrue(showDayArrow(34f))
        assertTrue(showDayArrow(80f))
    }

    @Test
    fun daySpacingAccountsForTheGestureBarBelowTheVisit() {
        // 568 × 320 dp at 200% text. Three buttons occupy the side. With
        // gestures the 24 dp navigation bar is below the pinned action.
        assertFalse(tightDaySpacing(296f, 50f))
        assertTrue(tightDaySpacing(272f, 50f))
        assertTrue(tightDaySpacing(283.5f, 35f))
        assertFalse(tightDaySpacing(284f, 35f))
        assertTrue(tightDaySpacing(284f, 50f))
        assertFalse(tightDaySpacing(286f, 50f))
    }

    @Test
    fun dayHeaderScrollsBeforeAStopBecomesTallerThanTheList() {
        // Inside system bars. Keep the header fixed on the two 320 × 568 cases.
        assertFalse(scrollDayHeader(320f, 496f, 39f))
        assertFalse(scrollDayHeader(520f, 296f, 39f))
        assertFalse(scrollDayHeader(320f, 408f, 23f))
        // Small phone in both orientations and two split-screen windows.
        assertTrue(scrollDayHeader(320f, 408f, 39f))
        assertTrue(scrollDayHeader(432f, 296f, 39f))
        assertTrue(scrollDayHeader(456f, 296f, 39f))
        assertTrue(scrollDayHeader(360f, 348f, 39f))
        assertTrue(scrollDayHeader(360f, 288f, 39f))
        assertFalse(scrollDayHeader(781f, 369f, 39f))
    }

    @Test
    fun largeReturnCardCanScrollAwayWithoutLosingTheDayAction() {
        assertFalse(scrollDayShortcut(Page.LIBRARY, 496f, 17f))
        assertTrue(scrollDayShortcut(Page.LIBRARY, 496f, 28f))
        assertTrue(scrollDayShortcut(Page.PROFILE, 320f, 17f))
        assertFalse(scrollDayShortcut(Page.PROFILE, 842f, 28f))
        assertFalse(scrollDayShortcut(Page.DAY, 320f, 34f))
        assertFalse(scrollDayShortcut(Page.DOCUMENT, 320f, 34f))
    }

    @Test
    fun keepTheSafetyActionAndFreeEnoughSpaceForTheWarningWhenRotated() {
        // Available width and height after system bars.
        assertTrue(useNavigationRail(520f, 296f))
        assertTrue(useNavigationRail(592f, 336f))
        assertTrue(useNavigationRail(781f, 369f))
        // The rail needs room for 360 dp of field content beside it.
        assertFalse(useNavigationRail(455f, 296f))
        assertTrue(useNavigationRail(456f, 399f))
        assertFalse(useNavigationRail(456f, 400f))
        assertFalse(useNavigationRail(320f, 496f))
        assertFalse(useNavigationRail(393f, 757f))
        assertFalse(scrollDayShortcut(Page.DAY, 296f, 34f))
    }

    @Test
    fun shortcutChecksCurrentAssignmentAndPendingWork() {
        assertNull(dayShortcut(job, visit, "other", obj(), emptyList()))
        assertNull(
            dayShortcut(job, visit.adding(obj("job_id" to "other")), "u", obj(), emptyList())
        )
        assertNull(
            dayShortcut(
                job,
                visit.adding(obj("equipment_at_start" to obj("id" to "old"))),
                "u",
                obj(),
                emptyList(),
            )
        )
        assertEquals(
            Route(Page.VISIT, "v", "j"),
            dayShortcut(job, visit, "u", obj(), emptyList())?.route,
        )
        val draft = Route(Page.REPAIR, "j", "a", 2)
        assertEquals(
            draft,
            dayShortcut(job, visit, "u", obj(draft.draft to obj("notes" to "waiting")), emptyList())
                ?.route,
        )
        val close = change("v", "/sessions/v/close", obj())
        assertEquals(Route(Page.SYNC), dayShortcut(job, visit, "u", obj(), listOf(close))?.route)
    }

    @Test
    fun searchNeverIncludesUnrelatedQueuedJobsOrReplacesNewerData() {
        val pending = change("one", "/jobs", obj("id" to "one", "reported_fault" to "Rattle"))
        val stored =
            job.adding(
                obj(
                    "asset" to
                        obj(
                            "site_address" to "1 North Lane",
                            "manufacturer_text" to "Aero",
                            "model_text" to "C14",
                        )
                )
            )
        assertEquals(
            listOf("j"),
            listJobs(listOf(stored), listOf(pending), Page.FIND, "north", false).map { it.id },
        )
        assertEquals(
            listOf("j"),
            listJobs(listOf(stored), listOf(pending), Page.FIND, "Aero C14", true).map { it.id },
        )
        assertEquals(
            listOf("one"),
            listJobs(emptyList(), listOf(pending), Page.FIND, "ratt", true).map { it.id },
        )
        val saved =
            listJobs(
                listOf(job),
                listOf(change("j", "/jobs", obj("id" to "j"))),
                Page.DAY,
                "",
                false,
            )
        assertEquals(2, saved.first().int("version"))
        assertTrue(listJobs(listOf(stored), listOf(pending), Page.HISTORY, "", false).isEmpty())
    }

    @Test
    fun savedHistoryIncludesOtherPagesByCompletionDate() = runBlocking {
        val work = ServiceStub().restore("u")
        work.store(
            historyPath,
            obj(
                "items" to
                    JSONArray()
                        .put(
                            job.adding(
                                obj(
                                    "status" to "closed",
                                    "closed_at" to "2026-01-02T10:00:00Z",
                                    "opened_at" to "2026-01-02T09:00:00Z",
                                )
                            )
                        )
            ),
        )
        work.store(
            "/jobs/k",
            job.adding(
                obj(
                    "id" to "k",
                    "status" to "cancelled",
                    "closed_at" to "2026-01-03T10:00:00Z",
                    "opened_at" to "2026-01-01T09:00:00Z",
                    "session" to obj(),
                )
            ),
        )
        val history = work.get(historyPath)
        assertTrue(history.flag("saved"))
        assertEquals(listOf("k", "j"), history.rows("items").map { it.id })
    }
}
