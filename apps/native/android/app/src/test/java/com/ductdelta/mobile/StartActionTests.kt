package com.ductdelta.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

class StartActionTests {
    private val route = Route(Page.START, "job", "unit", 3)
    private val job =
        obj(
            "id" to "job",
            "version" to 3,
            "assigned_to" to "tech",
            "status" to "open",
            "asset_id" to "unit",
            "asset" to obj("id" to "unit"),
        )
    private val visit = obj("id" to "visit", "job_id" to "job", "status" to "active")

    @Test
    fun startingRequiresCurrentAssignmentRevisionAndReviewedAudio() {
        fun choice(data: Record, fields: Map<String, String> = emptyMap()) =
            startAction(route, data, obj(), "tech", emptyList(), fields)
        assertEquals(StartAction.BEGIN, choice(job))
        assertEquals(StartAction.HIDDEN, choice(job, mapOf("pendingAudio" to "recording")))
        assertEquals(
            StartAction.BEGIN,
            choice(job, mapOf("_issueAudio" to "file", "issueAudio" to "ok")),
        )
        for (patch in
            listOf(
                obj("version" to 4),
                obj("assigned_to" to "different"),
                obj("asset" to obj("id" to "new")),
                obj("asset_id" to "new"),
                obj("id" to "other"),
                obj("status" to "cancelled"),
                obj("pending" to true),
            )) {
            assertEquals(StartAction.HIDDEN, choice(job.adding(patch)))
        }
        assertEquals(
            StartAction.HIDDEN,
            startAction(
                Route(Page.JOB, "job", "unit", 3),
                job,
                obj(),
                "tech",
                emptyList(),
                emptyMap(),
            ),
        )
    }

    @Test
    fun onlyACurrentActiveComparisonAcceptsObservations() {
        val current = job.adding(obj("version" to 4, "session" to visit))
        assertEquals(
            StartAction.HIDDEN,
            startAction(route, current, obj(), "tech", emptyList(), emptyMap()),
        )
        assertEquals(
            StartAction.ADD,
            startAction(route, current, visit, "tech", emptyList(), emptyMap()),
        )
        assertEquals(
            StartAction.HIDDEN,
            startAction(route, current, visit, "tech", emptyList(), mapOf("_issueAudio" to "file")),
        )
        val ended = visit.adding(obj("status" to "concluded"))
        assertEquals(
            StartAction.HIDDEN,
            startAction(route, current, ended, "tech", emptyList(), emptyMap()),
        )
        assertEquals(
            StartAction.HIDDEN,
            startAction(
                route,
                current.adding(obj("session" to ended)),
                visit,
                "tech",
                emptyList(),
                emptyMap(),
            ),
        )
    }
}
