package com.ductdelta.mobile

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class DayAssignmentTests {
    private val job =
        obj("id" to "job", "version" to 3, "status" to "open", "assigned_to" to "tech")
    private val person = obj("id" to "tech", "name" to "  Avery\n  Lee  ", "active" to true)
    private val another = "Assigned to another technician"

    @Test
    fun dayAndNormalizedJobsUseTheSameAssignment() {
        val row = job.adding(obj("details" to obj("assignee" to person)))
        val listed = listJobs(listOf(row), emptyList(), Page.DAY, "", false).single()
        for (current in listOf(row, listed, checkedJob(row))) {
            assertEquals("Assigned to you", assignedToLabel(current, "tech"))
            assertEquals("Assigned to Avery Lee", assignedToLabel(current, "lead"))
        }
        val inactive = job.adding(obj("assignee" to person.adding(obj("active" to false))))
        assertEquals("Assigned to Avery Lee (inactive)", assignedToLabel(inactive, "lead"))
    }

    @Test
    fun reassignmentCannotCarryAnEarlierNameOrAccountState() {
        val inactive = person.adding(obj("active" to false))
        val old = job.adding(obj("version" to 2, "assignee" to inactive))
        val mixed = job.adding(obj("details" to old))
        for (current in
            listOf(
                job,
                job.adding(obj("version" to 0, "assignee" to inactive)),
                old.adding(obj("version" to 3, "assigned_to" to "other")),
                mixed,
                mixed.adding(old),
                job.adding(obj("details" to obj("id" to "other-job", "assignee" to inactive))),
                job.adding(obj("details" to obj("assigned_to" to "other", "assignee" to inactive))),
                job.adding(obj("assignee" to inactive, "details" to obj("assignee" to person))),
            )) {
            assertEquals(another, assignedToLabel(current, "lead"))
        }
        assertEquals(
            "Assigned to you",
            assignedToLabel(old.adding(obj("assigned_to" to "lead")), "lead"),
        )
    }

    @Test
    fun savedDayDoesNotRestoreAnOlderNameForTheSameTechnician() {
        val work = ServiceStub().restore("lead", "lead")
        val path = "/jobs?view=day&assigned=anyone&include=details"
        val previous = job.adding(obj("version" to 2, "details" to obj("assignee" to person)))
        work.store(path, obj("items" to JSONArray().put(previous)))
        val before = work.cached(path).rows("items").single()
        assertEquals("Assigned to Avery Lee", assignedToLabel(before, "lead"))
        work.store("/jobs/job", job)
        work.store(path, obj("items" to JSONArray().put(previous)))
        val after = work.cached(path).rows("items").single()
        assertEquals(3, after.int("version"))
        assertEquals(another, assignedToLabel(after, "lead"))
    }

    @Test
    fun incompleteOrAmbiguousProfilesUseTheGenericLabel() {
        for (invalid in
            listOf(
                obj("id" to "tech", "name" to "Avery"),
                person.adding(obj("active" to 0)),
                person.adding(obj("active" to "false")),
                person.adding(obj("active" to JSONObject.NULL)),
                person.adding(obj("name" to 12)),
                person.adding(obj("name" to " \t ")),
                person.adding(obj("id" to "")),
            )) {
            assertEquals(another, assignedToLabel(job.adding(obj("assignee" to invalid)), "lead"))
        }
    }

    @Test
    fun unknownAssignmentsAndUnsentJobsDoNotClaimOwnership() {
        val create = change("new", "/jobs", obj("id" to "new", "reported_fault" to "Rattle"))
        val pending = listJobs(emptyList(), listOf(create), Page.DAY, "", false).single()
        assertEquals("", assignedToLabel(pending, "tech"))
        assertEquals("", assignedToLabel(job, ""))
        for (invalid in listOf(JSONObject.NULL, "", "  ", " tech", 12)) {
            assertEquals(
                "",
                assignedToLabel(
                    job.adding(obj("assigned_to" to invalid, "assignee" to person)),
                    "tech",
                ),
            )
        }
    }
}
