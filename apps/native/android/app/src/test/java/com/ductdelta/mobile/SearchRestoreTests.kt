package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class SearchRestoreTests {
    private fun job(id: String) =
        obj(
            "id" to id,
            "status" to "closed",
            "assigned_to" to "tech",
            "version" to 1,
            "reported_fault" to "Noise",
        )

    @Test
    fun backToFindUsesOnlyCurrentAuthorizedMatches() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val path = "/jobs?assigned=me&q=Noise&include=details"
        val jobs = listOf("first", "removed", "moved", "changed", "last").map(::job)
        service.request = { request, _ ->
            if (request == path) obj("items" to JSONArray(jobs), "next_cursor" to "page-two")
            else {
                assertEquals("/jobs/removed", request)
                throw ServiceError(403, "Access changed")
            }
        }
        val old = work.get(path)
        assertEquals(5, old.rows("items").size)
        assertEquals(
            403,
            (runCatching { work.get("/jobs/removed") }.exceptionOrNull() as ServiceError).status,
        )
        work.store("/jobs/moved", job("moved").put("version", 2).put("assigned_to", "other"))
        work.store("/jobs/changed", job("changed").put("version", 2).put("reported_fault", "Leak"))
        work.store("/jobs/last", job("last").put("version", 2).put("reported_fault", "Fan noise"))
        val restored = work.restored(path, old)
        assertEquals(listOf("first", "last"), restored.rows("items").map { it.id })
        assertEquals("Fan noise", restored.rows("items").last().str("reported_fault"))
        assertEquals("page-two", restored.str("next_cursor"))
    }

    @Test
    fun lateDirectoryMatchesAreCheckedAgainstTheNewestRecord() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val paths =
            listOf(
                Triple(
                    "/jobs?q=Noise",
                    job("j"),
                    job("j").put("version", 2).put("reported_fault", "Leak"),
                ),
                Triple(
                    "/assets?q=Noise",
                    obj("id" to "a", "version" to 1, "serial" to "Noise1"),
                    obj("id" to "a", "version" to 2, "serial" to "Quiet2"),
                ),
                Triple(
                    "/sites?q=Noise",
                    obj("id" to "s", "version" to 1, "name" to "Noise"),
                    obj("id" to "s", "version" to 2, "name" to "Grove"),
                ),
            )
        for ((path, old, fresh) in paths) {
            val detail = ReadFilter(path).path + "/" + old.id
            service.request = { _, _ ->
                work.store(detail, fresh)
                obj("items" to JSONArray().put(old), "next_cursor" to "more")
            }
            val reply = work.get(path)
            assertTrue(path, reply.rows("items").isEmpty())
            assertEquals("more", reply.str("next_cursor"))
            assertTrue(work.cached(path).rows("items").isEmpty())
            assertEquals(2, work.cached(detail).int("version"))
        }
    }

    @Test
    fun matchingSiteMustSurviveOtherRecordsOnTheSamePage() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val unit =
            obj(
                "id" to "u",
                "site_id" to "s",
                "site_name" to "West",
                "site_version" to 1,
                "version" to 1,
            )
        val a = job("one").put("asset_id", "u").put("asset", unit)
        val b =
            job("two")
                .put("reported_fault", "West wall")
                .put("asset_id", "u")
                .put("asset", unit.adding(obj("site_name" to "East", "site_version" to 2)))
        service.request = { _, _ -> obj("items" to JSONArray(listOf(a, b))) }
        val result = work.get("/jobs?q=West")
        assertEquals(listOf("two"), result.rows("items").map { it.id })
        assertEquals("East", result.rows("items").first().obj("asset").str("site_name"))
    }

    @Test
    fun historyRemovesRefusedReportAndReopenedJob() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val old =
            obj("items" to JSONArray(listOf(job("one").put("fix_record_id", "report"), job("two"))))
        work.store(historyPath, old)
        work.store("/jobs/two", job("two").put("version", 2).put("status", "open"))
        service.request = { _, _ -> throw ServiceError(404, "Missing") }
        assertEquals(
            404,
            (runCatching { work.get("/fix-records/report") }.exceptionOrNull() as ServiceError)
                .status,
        )
        val rows = work.restored(historyPath, old).rows("items")
        assertEquals(listOf("one"), rows.map { it.id })
        assertFalse(rows.single().has("fix_record_id"))
    }

    @Test
    fun identifyKeepsEarlierPagesWhenAppendingResults() {
        val work = ServiceStub().restore()
        val list =
            obj(
                "items" to
                    JSONArray().put(obj("id" to "one", "name" to "Fan", "model_text" to "Fan"))
            )
        for (path in listOf("/assets?q=Fan", "/sites?q=Fan", "/equipment-models?q=Fan")) {
            work.store(path, list)
            assertEquals(listOf("one"), work.restored(path, list).rows("items").map { it.id })
        }
    }

    @Test
    fun refusedSearchDoesNotBlockOrReopenWithAnUnrelatedSearch() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val denied = "/jobs?assigned=me&q=nois"
        val other = "/jobs?assigned=me&q=oise"
        val list = obj("items" to JSONArray().put(job("one")))
        work.store(other, list)
        service.request = { _, _ -> throw ServiceError(403, "Denied") }
        assertEquals(
            403,
            (runCatching { work.get("$denied&cursor=next") }.exceptionOrNull() as ServiceError)
                .status,
        )
        assertEquals(1, work.cached(other).rows("items").size)
        service.request = { _, _ -> list }
        work.get(other)
        assertEquals(0, work.cached(denied).length())
        assertTrue(work.restored(denied, list).rows("items").isEmpty())
        work.get(denied)
        assertEquals(1, work.restored(denied, list).rows("items").size)
    }

    @Test
    fun manualRefusalFiltersEarlierAndLateSearchResultsOnly() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val path = "/library/search?q=coil"
        assertEquals(0, work.restored(path, obj()).length())
        val gone = obj("page_id" to "gone")
        val matches =
            obj(
                "hits" to
                    JSONArray(
                        listOf(obj("id" to "first"), obj("id" to "gone"), obj("page_id" to "last"))
                    ),
                "parts" to JSONArray().put(gone),
                "fault_codes" to JSONArray().put(gone),
            )
        service.request = { _, _ -> matches }
        val old = work.get(path)
        service.request = { request, _ ->
            if (request == path) {
                assertEquals(
                    410,
                    (runCatching { work.get("/library/pages/gone") }.exceptionOrNull()
                            as ServiceError)
                        .status,
                )
                matches
            } else throw ServiceError(410, "Gone")
        }
        val late = work.get(path)
        for (page in listOf(late, work.restored(path, old))) {
            assertEquals(
                listOf("first", "last"),
                page.rows("hits").map { it.str("page_id").ifEmpty { it.id } },
            )
            assertTrue(page.rows("parts").isEmpty())
            assertTrue(page.rows("fault_codes").isEmpty())
        }
        service.request = { _, _ -> matches }
        val fresh = work.get(path)
        assertEquals(3, work.restored(path, fresh).rows("hits").size)
        assertEquals(2, work.restored(path, old).rows("hits").size)
    }
}
