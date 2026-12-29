package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class CitationCacheTests {
    private val source =
        obj(
            "id" to "p",
            "document_id" to "doc",
            "document_title" to "Service",
            "number" to 3,
            "kind" to "wiring",
            "text" to "Inspect the panel.",
            "warnings" to JSONArray(listOf("Isolate power.", "Wait for the fan to stop.")),
            "image_url" to "https://files.example.test/scan?temporary=1",
        )

    private suspend fun missing(work: Workspace, id: String = "p") {
        val failure = runCatching { work.manuals.page(id, work) }.exceptionOrNull()
        assertTrue(
            "Unexpected offline page $id",
            failure is IOException && failure !is ServiceError,
        )
    }

    @Test
    fun recentTextAndAllWarningsAreTemporaryAndBelongToOneLogin() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        api.request = { path, _ ->
            assertEquals("/library/pages/p", path)
            source.adding(obj("extra" to source.str("image_url")))
        }
        val live = work.manuals.page("p", work)
        assertEquals(source.str("image_url"), live.str("image_url"))
        live.getJSONArray("warnings").put(0, "Changed")
        api.request = { _, _ -> throw IOException() }
        val copy = work.manuals.page("p", work)
        assertTrue(copy.flag("temporary"))
        assertFalse(copy.flag("saved"))
        assertFalse(copy.has("image_url"))
        assertFalse(copy.has("extra"))
        assertEquals(source.strings("warnings"), copy.strings("warnings"))
        assertEquals(source.str("text"), copy.str("text"))
        copy.getJSONArray("warnings").put(0, "Changed")
        assertEquals(source.strings("warnings"), work.manuals.page("p", work).strings("warnings"))
        assertTrue(work.manuals.state.index.pages().isEmpty())
        assertFalse(
            api.storage.records.values.any { it.decodeToString().contains("Inspect the panel.") }
        )
        val other = api.restore("other")
        missing(other)
        assertTrue(
            runCatching { work.manuals.page("p", other) }.exceptionOrNull() is CancellationException
        )
        val previous = work.manuals
        api.request = { _, _ ->
            previous.close()
            source
        }
        assertTrue(
            runCatching { previous.page("p", work) }.exceptionOrNull() is CancellationException
        )
        api.request = { _, _ -> throw IOException() }
        work.restore()
        assertTrue(
            runCatching { previous.page("p", work) }.exceptionOrNull() is CancellationException
        )
        missing(work)
        missing(api.restore())
    }

    @Test
    fun refusalFromAnyReadRevokesTemporaryPageAndLateSuccess() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        for (status in listOf(403, 404, 410)) {
            api.request = { _, _ -> source }
            work.manuals.page("p", work)
            api.request = { _, _ -> throw ServiceError(status, "Gone") }
            assertEquals(
                status,
                (runCatching { work.manuals.page("p", work) }.exceptionOrNull() as ServiceError)
                    .status,
            )
            api.request = { _, _ -> throw IOException() }
            missing(work)
        }
        api.request = { _, _ -> source }
        work.manuals.page("p", work)
        api.request = { path, _ ->
            api.request = { _, _ -> throw ServiceError(403, "Gone") }
            assertEquals(
                403,
                (runCatching { work.get(path, save = false) }.exceptionOrNull() as ServiceError)
                    .status,
            )
            source
        }
        assertTrue(runCatching { work.manuals.page("p", work) }.isFailure)
        api.request = { _, _ -> throw IOException() }
        missing(work)
    }

    @Test
    fun invalidResponsesCannotSupplyOfflineText() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        for (change in
            listOf(
                obj("id" to "other"),
                obj("document_id" to "../doc"),
                obj("document_id" to "another"),
                obj("number" to 2),
                obj("number" to 0),
                obj("warnings" to JSONArray(listOf("One", 3))),
                obj("text" to false),
            )) {
            api.request = { _, _ -> source }
            work.manuals.page("p", work)
            api.request = { _, _ -> source.adding(change) }
            assertTrue(
                runCatching { work.manuals.page("p", work) }.exceptionOrNull() is ServiceError
            )
            api.request = { _, _ -> throw IOException() }
            missing(work)
        }
        api.request = { _, _ -> error("Unsafe page path") }
        assertTrue(
            runCatching { work.manuals.page("../doc", work) }.exceptionOrNull() is ServiceError
        )
    }

    @Test
    fun newDownloadSupersedesTemporaryTextEvenAfterRemoval() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        api.request = { _, _ -> source }
        work.manuals.page("p", work)
        api.request = { _, _ -> source.adding(obj("id" to "sibling", "number" to 2)) }
        work.manuals.page("sibling", work)
        val unit = ManualUnit("asset", "model", "Test")
        var pages =
            JSONArray()
                .put(
                    source.adding(
                        obj(
                            "image_url" to "",
                            "text" to "Revised",
                            "warnings" to JSONArray().put("Revised warning."),
                        )
                    )
                )
        val download: suspend (String, Record?) -> Record = { _, _ ->
            obj(
                "equipment_model_id" to unit.model,
                "pages" to pages,
                "parts" to JSONArray(),
                "fault_codes" to JSONArray(),
            )
        }
        api.request = { _, _ ->
            api.request = download
            work.manuals.fetch(unit, work)
            source
        }
        assertEquals("Revised", work.manuals.page("p", work).str("text"))
        api.request = { _, _ -> throw ServiceError(503, "Temporary") }
        val copy = work.manuals.page("p", work)
        assertTrue(copy.flag("saved"))
        assertFalse(copy.flag("temporary"))
        assertEquals(listOf("Revised warning."), copy.strings("warnings"))
        assertEquals("Revised", copy.str("text"))
        pages = JSONArray()
        api.request = download
        work.manuals.fetch(unit, work)
        api.request = { _, _ -> throw IOException() }
        missing(work)
        missing(work, "sibling")
    }

    @Test
    fun evictsLeastRecentlyUsedAndNeverTruncatesWarnings() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        api.request = { path, _ -> source.adding(obj("id" to path.substringAfterLast("/"))) }
        val read = api.request
        for (i in 1..12) work.manuals.page("p$i", work)
        api.request = { _, _ -> throw ServiceError(503, "Temporary") }
        work.manuals.page("p1", work)
        api.request = read
        work.manuals.page("p13", work)
        api.request = { _, _ ->
            source.adding(obj("warnings" to JSONArray().put("!".repeat(200_000))))
        }
        work.manuals.page("p", work)
        api.request = { _, _ -> throw IOException() }
        missing(work, "p2")
        missing(work)
        work.manuals.page("p1", work)
        assertEquals("p13", work.manuals.page("p13", work).id)
    }
}
