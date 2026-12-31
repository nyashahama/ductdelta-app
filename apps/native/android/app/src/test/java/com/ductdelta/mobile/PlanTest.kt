package com.ductdelta.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PlanTest {
    private val job = obj("id" to "j", "asset_id" to "a", "version" to 2)
    private val plan =
        obj(
            "owner_id" to "owner",
            "owner_active" to true,
            "overdue" to false,
            "owner_name" to "Alex",
            "job_id" to "j",
            "result" to "awaiting_part",
            "summary" to "Part ordered",
            "next_action" to "Check delivery",
            "update_by" to "2032-02-29",
        )

    @Test
    fun useWheelsIfTheSystemMonthGridWillNotFit() {
        assertTrue(useDateWheels(568f, 320f, 1f))
        assertTrue(useDateWheels(640f, 360f, 2f))
        assertTrue(useDateWheels(320f, 720f, 1f))
        assertTrue(useDateWheels(420f, 840f, 2f))
        assertFalse(useDateWheels(360f, 640f, 1f))
        assertFalse(useDateWheels(412f, 892f, 1.15f))
    }

    @Test
    fun calendarRespectsTheCompanyDayAndAcceptedDraftFormats() {
        val today = "2032-02-28"
        val date = planCalendar("20320229", obj(), today)
        assertEquals("2032-02-29", date.selection.toString())
        assertEquals(today, date.minimum.toString())
        for (value in listOf("", "2032-02", "2031-02-29", "2032-02-27")) {
            val fallback = planCalendar(value, obj(), today)
            assertEquals(today, fallback.selection.toString())
        }
        val expired = plan.adding(obj("overdue" to true))
        val corrected = planCalendar(today, expired, today)
        assertEquals("2032-03-01", corrected.minimum.toString())
        assertEquals(corrected.minimum, corrected.selection)
        val later = planCalendar("", expired, "2032-03-08")
        assertEquals("2032-03-08", later.minimum.toString())
    }

    @Test
    fun officeMustConfirmTheUpdateIsStillCurrent() {
        val state = obj("job" to job, "pending" to plan)
        for (invalid in listOf(null, JSONObject.NULL, "true", "false", 1, 0)) {
            val unverified = json(plan.toString()).apply { put("overdue", invalid) }
            val fresh = state.adding(obj("pending" to unverified))
            assertEquals(PlanStrings.unverifiedDate, savedDateWarning(unverified, "2032-02-29"))
            assertNull(customerUpdate(fresh, "j", "a", "2032-02-29"))
            assertFalse(samePlan(state, fresh))
        }
    }

    @Test
    fun neverCopyUnconfirmedOrExpiredPlan() {
        val day = "2032-02-29"
        val state = obj("job" to job, "pending" to plan)
        assertNotNull(customerUpdate(state, "j", "a", day))
        assertNull(customerUpdate(state, "j", "b", day))
        assertNull(customerUpdate(state, "j", "a", "2032-03-01"))
        for (change in
            listOf(
                obj("overdue" to true),
                obj("owner_active" to false),
                obj("job_id" to "other"),
                obj("update_by" to "2033-02-29"),
                obj("next_action" to ""),
            )) {
            val other = state.adding(obj("pending" to plan.adding(change)))
            assertNull(customerUpdate(other, "j", "a", day))
        }
        assertFalse(
            samePlan(state, state.adding(obj("pending" to plan.adding(obj("owner_id" to "other")))))
        )
        assertFalse(samePlan(state, state.adding(obj("job" to job.adding(obj("version" to 3))))))
        assertTrue(samePlan(state, state))
        assertTrue(planReceipt(job, "j", "a", 1))
        assertFalse(planReceipt(job, "j", "b", 1))
        assertFalse(planReceipt(job, "j", "a", 2))
    }

    @Test
    fun companyCalendar() {
        assertEquals("2032-02-29", planDate("20320229"))
        assertNull(planDate("2031-02-29"))
        assertNull(planDate("2031-2-1"))
        assertNull(planDate("2031-00-01"))
        assertEquals("2031-05-16", planDate("2031-05-16"))
    }
}
