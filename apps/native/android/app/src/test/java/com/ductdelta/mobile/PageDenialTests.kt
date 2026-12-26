package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

private class PageStorage(private val base: MemoryStore) : Storage {
    var blockIndex = false
    var failedWrites = 0

    override fun read(key: String) = base.read(key)

    override fun clear(scope: String) = base.clear(scope)

    override fun write(key: String, bytes: ByteArray?) {
        if (blockIndex && key.endsWith("\nlibrary\nindex")) {
            failedWrites++
            throw IOException("Index unavailable")
        }
        base.write(key, bytes)
    }
}

class PageDenialTests {
    @Test
    fun liveScanRequiresTheSamePageAndNoLaterDenial() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val other = api.restore("other")
        val url = "https://objects.example.test/scan"
        val page =
            obj(
                "id" to "p",
                "document_id" to "doc",
                "document_title" to "Aero",
                "number" to 2,
                "text" to "",
                "warnings" to JSONArray(),
                "image_url" to url,
            )
        api.request = { _, _ -> page }
        api.fetch = { _, _ -> byteArrayOf(1) }
        work.manuals.page("p", work)
        assertArrayEquals(byteArrayOf(1), work.manuals.image("p", url, work))
        assertTrue(runCatching { work.manuals.image("p", url, other) }.isFailure)
        assertTrue(runCatching { work.manuals.image("p", url + "/other", work) }.isFailure)
        api.request = { _, _ -> throw ServiceError(410, "Gone") }
        api.fetch = { _, _ ->
            val denied = runCatching { work.manuals.page("p", work) }.exceptionOrNull()
            assertEquals(410, (denied as? ServiceError)?.status)
            byteArrayOf(2)
        }
        assertTrue(runCatching { work.manuals.image("p", url, work) }.isFailure)
        var requested = false
        api.fetch = { _, _ ->
            requested = true
            byteArrayOf(2)
        }
        assertTrue(runCatching { work.manuals.image("p", url, work) }.isFailure)
        assertFalse(requested)
        api.request = { _, _ -> page }
        api.fetch = { _, _ -> byteArrayOf(3) }
        work.manuals.page("p", work)
        assertArrayEquals(byteArrayOf(3), work.manuals.image("p", url, work))
    }

    @Test
    fun gonePageStaysHiddenAcrossFailedIndexWriteAndOfflineRestart() = runBlocking {
        val api = ServiceStub()
        val disk = PageStorage(api.storage)
        api.restore()
        val work = Workspace(api.origin, api, disk).apply { restore() }
        val unit = ManualUnit("asset", "model", "Aero")
        val ids = listOf("gone", "kept")
        val pages =
            ids.mapIndexed { number, id ->
                obj(
                    "id" to id,
                    "document_id" to "doc",
                    "document_title" to "Aero",
                    "number" to number + 1,
                    "text" to "Instructions $id",
                    "warnings" to JSONArray(),
                    "image_url" to "https://objects.example.test/$id",
                )
            }
        val links =
            pages.map {
                obj("page_id" to it.id, "document_id" to "doc", "page_number" to it.int("number"))
            }
        val bundle =
            obj(
                "equipment_model_id" to unit.model,
                "pages" to JSONArray(pages),
                "parts" to
                    JSONArray(links.map { it.adding(obj("id" to "part-" + it.str("page_id"))) }),
                "fault_codes" to
                    JSONArray(links.map { it.adding(obj("id" to "code-" + it.str("page_id"))) }),
            )
        val png =
            java.util.Base64.getDecoder()
                .decode(
                    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
                )
        api.request = { _, _ -> bundle }
        api.fetch = { _, _ -> png }
        work.manuals.fetch(unit, work)
        assertEquals(ids.toSet(), work.manuals.state.available)

        disk.blockIndex = true
        api.request = { _, _ -> throw ServiceError(410, "Gone") }
        val denied = runCatching { work.manuals.page("gone", work) }.exceptionOrNull()
        assertEquals(410, (denied as? ServiceError)?.status)
        assertEquals(1, disk.failedWrites)
        assertFalse(work.manuals.state.index.byID.containsKey("gone"))
        assertEquals(setOf("kept"), work.manuals.state.available)
        work.manuals.close()

        api.request = { _, _ -> throw IOException("Offline") }
        val restart = Workspace(api.origin, api, disk).apply { restore() }
        assertTrue(runCatching { restart.manuals.load() }.exceptionOrNull() is IOException)
        assertTrue(restart.manuals.state.index.pages().isEmpty())
        disk.blockIndex = false
        assertTrue(
            runCatching { restart.manuals.page("gone", restart) }.exceptionOrNull() is IOException
        )
        val saved = restart.manuals.state
        assertEquals(listOf("kept"), saved.index.pages().map { it.id })
        assertEquals(
            listOf("code-kept"),
            saved.index.model(unit.model).rows("fault_codes").map { it.id },
        )
        assertEquals(listOf("part-kept"), saved.index.model(unit.model).rows("parts").map { it.id })
        assertFalse(saved.complete(unit.model))
        assertEquals(setOf("kept"), saved.available)
        assertFalse(api.storage.records.keys.any { it.endsWith("\nscans\ngone") })
        assertEquals("Instructions kept", restart.manuals.page("kept", restart).str("text"))
        assertArrayEquals(png, restart.manuals.image("kept", "", restart))

        api.request = { _, _ -> bundle }
        restart.manuals.fetch(unit, restart)
        val again = api.restore()
        again.manuals.load()
        assertEquals(ids.toSet(), again.manuals.state.available)
    }
}
