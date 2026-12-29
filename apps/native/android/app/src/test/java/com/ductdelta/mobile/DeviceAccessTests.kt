package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class DeviceAccessTests {
    private val mine =
        obj(
            "id" to "0199d809-a273-7d9d-84f7-110e64672982",
            "current" to true,
            "kind" to "bearer",
            "created_at" to "2026-01-01T12:02:00Z",
            "last_seen_at" to "2026-01-01T12:02:00Z",
            "user_agent" to "Android 15",
        )
    private val target =
        obj(
            "id" to "0199d809-a273-7d9d-84f7-110e64672983",
            "current" to false,
            "kind" to "bearer",
            "created_at" to "2026-01-01T12:01:09Z",
            "last_seen_at" to "2026-01-01T12:02:01Z",
            "user_agent" to "CFNetwork Darwin",
        )

    private fun items(vararg rows: Record) = obj("items" to JSONArray(rows.toList()))

    private val list = items(target, mine)

    @Test
    fun theCurrentPhoneAndSimilarSessionsCanBeToldApart() {
        val twin = target.adding(obj("id" to uuid7()))
        val web =
            target.adding(
                obj(
                    "id" to uuid7(),
                    "kind" to "cookie",
                    "user_agent" to "Linux Android Chrome/1 Safari/2 EdgA/3",
                )
            )
        val rows = checkNotNull(deviceRows(items(web, twin, mine, target)))
        assertEquals(mine.id, rows.first().id)
        assertEquals("Android phone", rows.first().name)
        assertEquals("Edge on Android", rows.first { it.id == web.id }.name)
        val phones = rows.filter { it.name == "iPhone" }
        assertEquals(2, phones.size)
        assertEquals(setOf("1 of 2", "2 of 2"), phones.map { it.distinction }.toSet())
        assertEquals(target.str("created_at"), phones.first().signedIn)
        for (wrong in
            listOf(
                items(target),
                items(mine, mine),
                items(mine, target, target),
                items(mine, target.adding(obj("id" to "../other"))),
                items(mine, target.adding(obj("current" to 0))),
                items(mine, target.adding(obj("kind" to "admin"))),
                items(mine, target.adding(obj("created_at" to "yesterday"))),
                items(mine, target.adding(obj("current" to true))),
            )) {
            assertNull(deviceRows(wrong))
        }
    }

    @Test
    fun neverRevokeThisDeviceOrAChangedSelection() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        assertNull(work.deviceReview(list, mine.id))
        val review = checkNotNull(work.deviceReview(list, target.id))
        var calls = 0
        api.request = { _, _ ->
            calls++
            obj()
        }
        val updated = target.adding(obj("created_at" to "2026-02-01T12:01:09Z"))
        for (response in listOf(obj(), items(mine), items(mine, updated))) {
            assertTrue(runCatching { work.revokeDevice(review, response) }.isFailure)
        }
        val other = api.restore("different")
        assertTrue(runCatching { other.revokeDevice(review, list) }.isFailure)
        assertEquals(0, calls)
    }

    @Test
    fun onlyFreshAbsenceConfirmsARemoteSignOut() = runBlocking {
        for (code in listOf(0, 204, 404, 429, 503)) {
            val api = ServiceStub()
            val work = api.restore()
            val review = checkNotNull(work.deviceReview(list, target.id))
            val methods = mutableListOf<String>()
            api.inspect = { method, _, _ -> methods.add(method) }
            api.request = { path, _ ->
                if (path == "/auth/sessions") items(mine)
                else {
                    assertEquals("/auth/sessions/" + target.id, path)
                    when (code) {
                        0 -> throw IOException("No connection")
                        204 -> obj()
                        else -> throw ServiceError(code, "Not confirmed", if (code == 429) 1 else 0)
                    }
                }
            }
            if (code in listOf(0, 204, 404)) {
                val fresh = work.revokeDevice(review, list)
                assertEquals(listOf(mine.id), fresh.rows("items").map { it.id })
                assertEquals(listOf("DELETE", "GET"), methods)
            } else {
                val issue =
                    runCatching { work.revokeDevice(review, list) }.exceptionOrNull()
                        as ServiceError
                assertEquals(code, issue.status)
                assertEquals(listOf("DELETE"), methods)
            }
        }
        for (response in listOf(list, obj(), items(), items(mine.adding(obj("id" to uuid7()))))) {
            val api = ServiceStub()
            val work = api.restore()
            val review = checkNotNull(work.deviceReview(list, target.id))
            api.request = { path, _ ->
                if (path == "/auth/sessions") response else throw IOException()
            }
            assertTrue(runCatching { work.revokeDevice(review, list) }.isFailure)
        }
    }

    @Test
    fun countdownDoesNotRevokeOrReopenAfterCancel() {
        val work = ServiceStub().restore()
        val review = checkNotNull(work.deviceReview(list, target.id))
        val state = DevicePrompt()
        state.review = review
        state.pause(60, now = 1000L)
        state.tick(60500L)
        assertEquals(1, state.wait)
        assertFalse(state.canConfirm(review, false))
        state.review = null
        state.tick(61000L)
        assertEquals(0, state.wait)
        assertNull(state.review)
        assertFalse(state.canConfirm(review, false))
        state.review = review
        assertFalse(state.canConfirm(review, true))
        assertTrue(state.canConfirm(review, false))
    }
}
