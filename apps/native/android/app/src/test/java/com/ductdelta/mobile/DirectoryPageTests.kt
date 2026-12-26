package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class DirectoryPageTests {
    @Test
    fun pickerKeepsTheCursorAndTakesOnlyCurrentRows() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val first =
            obj("id" to "one", "version" to 1, "name" to "North Shop", "address" to "10 Oak")
        val next = obj("id" to "two", "version" to 1, "name" to "North Shop", "address" to "20 Oak")
        val path = "/sites?q=North&limit=50"
        api.request = { p, _ ->
            if (p == path) obj("items" to JSONArray().put(first), "next_cursor" to "next+")
            else {
                assertEquals("next+", ReadFilter(p).cursor)
                work.store("/sites/one", first.adding(obj("version" to 2, "name" to "East Shop")))
                obj("items" to JSONArray().put(next))
            }
        }
        val one = work.directoryPage(path, obj())
        val all = work.directoryPage(path, one)
        assertEquals(listOf("two"), all.rows("items").map { it.id })
        api.request = { _, _ -> throw IOException() }
        assertTrue(runCatching { work.directoryPage(path, one) }.exceptionOrNull() is ServiceError)
    }

    @Test
    fun savedDirectoryCanPageWithoutNetworkAndFreshEmptyWins() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val units = (0 until 92).map { obj("id" to "u$it", "version" to 1, "serial" to "A$it") }
        work.store("/assets", obj("items" to JSONArray(units)))
        val path = "/assets?q=A&limit=50"
        val first = work.directoryPage(path, obj())
        assertTrue(first.flag("saved"))
        assertEquals(50, first.rows("items").size)
        api.request = { _, _ ->
            fail("A local offset needs no live request")
            obj()
        }
        val all = work.directoryPage(path, first)
        assertEquals(92, all.rows("items").map { it.id }.toSet().size)
        api.request = { _, _ -> obj("items" to JSONArray()) }
        val live = work.directoryPage(path, obj())
        assertTrue(live.rows("items").isEmpty())
        assertFalse(live.flag("saved"))
    }
}
