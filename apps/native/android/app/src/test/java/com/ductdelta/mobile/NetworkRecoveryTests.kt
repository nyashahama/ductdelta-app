package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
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
    fun reconnectDuringAJobReadKeepsTheSavedLabelUntilTheNextLiveJob() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val network = NetworkRecovery(work.epoch)
        val route = Route(Page.JOB, "j")
        var reads = 0
        api.request = { path, _ ->
            if (path == "/me") work.profile
            else {
                assertEquals("/jobs/j", path)
                reads++
                if (reads == 2) {
                    // Signal comes back before the first interrupted refresh returns.
                    network.observe(false)
                    network.observe(true)
                    assertFalse(network.take(work.epoch, busy = true, retryIn = 0))
                    throw IOException("Connection lost")
                }
                obj("id" to "j", "assigned_to" to "tech", "status" to "open", "version" to reads)
            }
        }
        val initial = work.get(route.path)
        network.observe(false)
        assertTrue(work.savedDetail(route, route.markSaved(initial)).isNotEmpty())
        network.observe(true)
        assertTrue(network.take(work.epoch, busy = false, retryIn = work.retryIn()))
        val saved = work.get(route.path)
        assertEquals(1, saved.int("version"))
        work.refreshAccount()
        assertFalse(work.offline)
        assertTrue(work.savedDetail(route, saved).isNotEmpty())
        assertTrue(network.take(work.epoch, busy = false, retryIn = work.retryIn()))
        val fresh = work.get(route.path)
        assertEquals(3, fresh.int("version"))
        assertTrue(work.savedDetail(route, fresh).isEmpty())
        assertFalse(network.take(work.epoch, busy = false, retryIn = work.retryIn()))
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
