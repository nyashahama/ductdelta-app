package com.ductdelta.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReplayScheduleTests {
    @Test
    fun idleBackoffCapAndSuccessfulBatch() {
        val schedule = ReplaySchedule()
        var now = 1_000L
        assertFalse(schedule.isDue(now))
        assertTrue(schedule.mayStart(now))
        for (seconds in listOf(1, 2, 4, 8, 16, 32, 60, 60)) {
            schedule.recordFailure(now, jitter = 0)
            now += seconds * 1_000
            assertFalse(schedule.isDue(now - 1))
            assertTrue(schedule.isDue(now))
        }
        schedule.reset()
        assertFalse(schedule.isDue(now))
        schedule.recordFailure(now, jitter = 0)
        assertTrue(schedule.isDue(now + 1_000))
    }

    @Test
    fun enqueueWaitsForLocalBackoffButManualRetryCanInterruptIt() {
        val schedule = ReplaySchedule()
        schedule.recordFailure(0, jitter = -200)
        assertEquals(0, schedule.retryIn(0))
        assertFalse(schedule.mayStart(799))
        assertTrue(schedule.mayStart(799, interrupt = true))
        assertTrue(schedule.isDue(800))
        schedule.recordFailure(800, jitter = 200)
        assertFalse(schedule.isDue(3_199))
        assertTrue(schedule.isDue(3_200))
    }

    @Test
    fun serverWaitSurvivesRestartWithoutRoundingDown() {
        val schedule = ReplaySchedule()
        schedule.recordFailure(1_999, retryAfter = 120, jitter = -200)
        val restored = ReplaySchedule(serverUntilMs = schedule.serverUntilMs)
        assertEquals(120, restored.retryIn(2_000))
        assertEquals(1, restored.retryIn(121_998))
        assertFalse(restored.mayStart(121_998, interrupt = true))
        assertTrue(restored.isDue(121_999))
        assertEquals(1, ReplaySchedule(legacyUntilSeconds = 122).retryIn(121_999))
    }

    @Test
    fun shortServerWaitCanExpireBeforeAutomaticRetry() {
        val schedule = ReplaySchedule()
        schedule.recordFailure(0, retryAfter = 1, jitter = 200)
        assertFalse(schedule.mayStart(999, interrupt = true))
        assertTrue(schedule.mayStart(1_000, interrupt = true))
        assertFalse(schedule.mayStart(1_000))
        assertTrue(schedule.isDue(1_200))
    }
}
