package com.ductdelta.mobile

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NetworkRecoveryTests {
    @Test
    fun bindAndHealthyNetworkChangesDoNotRefresh() {
        val path = NetworkRecovery(1)
        path.observe(true)
        path.observe(true)
        assertFalse(path.take(1, busy = false, retryIn = 0))
        path.observe(false)
        assertFalse(path.take(1, busy = false, retryIn = 0))
        path.observe(true)
        assertTrue(path.take(1, busy = false, retryIn = 0))
        path.observe(true)
        assertFalse(path.take(1, busy = false, retryIn = 0))
    }

    @Test
    fun offlineStartAndBusyRecoveryWaitForTheLatestPath() {
        val path = NetworkRecovery(1)
        path.observe(false)
        path.observe(true)
        assertFalse(path.take(1, busy = true, retryIn = 0))
        path.observe(false)
        assertFalse(path.take(1, busy = false, retryIn = 0))
        path.observe(true)
        assertFalse(path.take(1, busy = true, retryIn = 0))
        path.observe(true)
        assertTrue(path.take(1, busy = false, retryIn = 0))
        assertFalse(path.take(1, busy = false, retryIn = 0))
    }

    @Test
    fun pauseSignOutAndServerWaitDiscardDeferredRecovery() {
        for ((epoch, wait) in listOf(null to 0, 2L to 0, 1L to 9)) {
            val path = NetworkRecovery(1)
            path.observe(false)
            path.observe(true)
            assertFalse(path.take(epoch, busy = true, retryIn = wait))
            assertFalse(path.take(1, busy = false, retryIn = 0))
        }
    }
}
