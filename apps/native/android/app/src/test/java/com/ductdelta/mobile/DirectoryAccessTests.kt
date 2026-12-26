package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class DirectoryAccessTests {
    private val site =
        obj("id" to "s", "name" to "North Shop", "address" to "123 Oak Ave", "version" to 1)
    private val asset =
        obj(
            "id" to "u",
            "site_id" to "s",
            "site_name" to "North Shop",
            "site_version" to 1,
            "serial" to "S-123",
            "version" to 1,
        )

    @Test
    fun failedDirectoryReadHidesOtherTermsButNotAssignedWorkUntilSuccess() = runBlocking {
        for (path in listOf("/sites", "/assets")) {
            for (status in listOf(403, 404, 410)) {
                val api = ServiceStub()
                val work = api.restore()
                val row = if (path == "/assets") asset else site
                work.store(
                    "/jobs/j",
                    obj(
                        "id" to "j",
                        "asset_id" to "u",
                        "asset" to asset,
                        "version" to 1,
                        "assigned_to" to "tech",
                    ),
                )
                work.store("/sites/s", site)
                val other = path + "?q=123&limit=50"
                val first = work.cached(other)
                assertEquals(listOf(row.id), first.rows("items").map { it.id })
                api.request = { _, _ -> throw ServiceError(status, "No directory") }
                assertEquals(
                    status,
                    (runCatching { work.get(path + "?q=North&cursor=page2") }.exceptionOrNull()
                            as ServiceError)
                        .status,
                )
                assertEquals(0, work.cached(path).length())
                assertTrue(work.restored(other, first).rows("items").isEmpty())
                assertEquals("North Shop", work.cached("/jobs/j").obj("asset").str("site_name"))
                api.request = { _, _ -> throw IOException() }
                assertTrue(runCatching { work.get(other) }.exceptionOrNull() is IOException)
                work.store(path, obj("items" to JSONArray().put(row)))
                assertEquals(0, work.cached(other).length())
                api.request = { _, _ -> obj("items" to JSONArray().put(row)) }
                work.get(path + "?q=Shop")
                assertEquals(listOf(row.id), work.cached(other).rows("items").map { it.id })
            }
        }
    }

    @Test
    fun newerDirectoryReadOutranksEarlierRefusal() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        api.request = { path, _ ->
            if (path == "/sites?q=North") {
                work.get("/sites?q=Oak")
                throw ServiceError(403, "Earlier refusal")
            }
            obj("items" to JSONArray().put(site))
        }
        runCatching { work.get("/sites?q=North") }
        assertEquals(listOf("s"), work.cached("/sites?q=North").rows("items").map { it.id })
    }
}
