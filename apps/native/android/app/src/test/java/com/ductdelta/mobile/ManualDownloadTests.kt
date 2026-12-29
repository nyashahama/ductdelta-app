package com.ductdelta.mobile

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class ManualDownloadTests {
    private val unit = ManualUnit("asset", "model", "Aero")
    private val text =
        obj(
            "id" to "text",
            "document_id" to "doc",
            "document_title" to "Aero",
            "number" to 1,
            "text" to "Instructions",
            "warnings" to JSONArray(),
            "image_url" to "",
        )
    private val address = "https://objects.example.test/scan?temporary=1"
    private val scan =
        text.adding(
            obj(
                "id" to "scan",
                "number" to 2,
                "image_url" to address,
                "scan" to false,
                "available" to true,
            )
        )

    private fun bundle(vararg pages: Record) =
        obj(
            "equipment_model_id" to unit.model,
            "pages" to JSONArray(pages.toList()),
            "fault_codes" to JSONArray(),
            "parts" to JSONArray(),
        )

    @Test
    fun textNeedsNoScanButEmptyOrMissingPagesAreIncomplete() {
        val storage = MemoryStore()
        val store = ManualStore(storage, "manual")
        for (response in listOf(bundle(), bundle(text.adding(obj("text" to " "))))) {
            assertFalse(store.replace(response, unit.model, unit.name).complete(unit.model))
        }
        val saved = store.replace(bundle(text), unit.model, unit.name)
        assertTrue(saved.available.isEmpty())
        assertTrue(saved.complete(unit.model))
        assertTrue(ManualStore(storage, "manual").load().recent(unit.model))
        val missing = ManualIndex(saved.index.snapshot.put("pages", obj()))
        assertFalse(ManualState(missing, setOf(text.id)).recent(unit.model))
        val now = java.time.Instant.now().epochSecond
        for (checked in listOf(now - 300, now + 60, Long.MIN_VALUE)) {
            val entry = saved.index.model(unit.model).adding(obj("checked" to checked))
            val index = ManualIndex(saved.index.snapshot.put("models", JSONArray().put(entry)))
            assertFalse(ManualState(index).recent(unit.model))
        }
    }

    @Test
    fun downloadUsesTheShelfOfTheRequestingAccount() = runBlocking {
        val api = ServiceStub()
        val original = api.restore()
        val other = api.restore("second")
        api.request = { _, _ -> bundle(text) }
        val error = runCatching { original.manuals.fetch(unit, other) }.exceptionOrNull()
        assertTrue(error is kotlinx.coroutines.CancellationException)
        assertTrue(original.manuals.state.index.byID.isEmpty())
        assertTrue(other.manuals.state.index.byID.isEmpty())
    }

    @Test
    fun changedModelReplacesAnActiveDownloadForTheSameUnit() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val replacement = ManualUnit(unit.id, "new", "Replacement")
        val started = CompletableDeferred<Unit>()
        val next =
            bundle(text.adding(obj("id" to "new-page", "document_id" to "new-doc")))
                .put("equipment_model_id", "new")
        api.request = { _, _ ->
            api.request = { _, _ -> next }
            started.complete(Unit)
            delay(1000)
            bundle(text)
        }
        val original = async { work.manuals.fetch(unit, work) }
        started.await()
        work.manuals.fetch(replacement, work)
        assertTrue(
            runCatching { original.await() }.exceptionOrNull()
                is kotlinx.coroutines.CancellationException
        )
        assertTrue(work.manuals.downloads.isEmpty())
        assertTrue(work.manuals.state.index.pages(unit.model).isEmpty())
        assertEquals(listOf("new-page"), work.manuals.state.index.pages("new").map { it.id })
        assertFalse(unit.id in work.manuals.state.changed)
    }

    @Test
    fun mixedBundleRequiresOnlyAdvertisedScansOnDisk() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        api.request = { _, _ -> bundle(text, scan) }
        val png =
            java.util.Base64.getDecoder()
                .decode(
                    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
                )
        var requests = 0
        api.fetch = { url, token ->
            assertEquals(address, url)
            assertTrue(token.isEmpty())
            if (++requests == 1) byteArrayOf() else png
        }
        work.manuals.fetch(unit, work)
        assertFalse(work.manuals.state.recent(unit.model))
        work.manuals.fetch(unit, work)
        assertEquals(setOf(scan.id), work.manuals.state.available)
        assertTrue(work.manuals.state.recent(unit.model))
        val restored = api.restore()
        restored.manuals.load()
        assertTrue(restored.manuals.state.recent(unit.model))
        restored.manuals.fetch(unit, restored)
        assertEquals(2, requests)
        api.request = { _, _ -> throw ServiceError(410, "Gone") }
        assertEquals(
            410,
            (runCatching { restored.manuals.page(scan.id, restored) }.exceptionOrNull()
                    as ServiceError)
                .status,
        )
        val again = api.restore()
        again.manuals.load()
        assertTrue(again.manuals.state.available.isEmpty())
        assertEquals(listOf(text.id), again.manuals.state.index.pages(unit.model).map { it.id })
        assertFalse(again.manuals.state.recent(unit.model))
    }

    @Test
    fun gonePageStaysOutOfAnOlderDownloadUntilANewRequest() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val part =
            obj("id" to "part", "page_id" to "scan", "document_id" to "doc", "page_number" to 2)
        val response =
            bundle(text, scan)
                .put("parts", JSONArray().put(part))
                .put("fault_codes", JSONArray().put(part))
        api.request = { path, _ ->
            if (path == "/library/pages/scan") throw ServiceError(410, "Gone")
            assertEquals(
                410,
                (runCatching { work.manuals.page("scan", work) }.exceptionOrNull() as ServiceError)
                    .status,
            )
            response
        }
        api.fetch = { _, _ -> error("Refused scan requested") }
        work.manuals.fetch(unit, work)
        val saved = work.manuals.state
        assertEquals(listOf(text.id), saved.index.pages(unit.model).map { it.id })
        assertTrue(saved.index.model(unit.model).rows("parts").isEmpty())
        assertTrue(saved.index.model(unit.model).rows("fault_codes").isEmpty())
        assertFalse(saved.complete(unit.model))
        assertFalse(saved.recent(unit.model))
        assertTrue(unit.model in work.manuals.stale)
        api.request = { _, _ -> response }
        api.fetch = { _, _ -> byteArrayOf() }
        work.manuals.fetch(unit, work)
        assertEquals(scan.id, work.manuals.state.index.page(scan.id).id)
        assertFalse(unit.model in work.manuals.stale)
    }

    @Test
    fun lateDownloadCannotRemoveAReauthorizedSharedPage() {
        val store = ManualStore(MemoryStore(), "manual")
        val first = store.replace(bundle(text, scan), unit.model, unit.name)
        val refused = store.forget(scan.id)
        assertFalse(refused.complete(unit.model))
        val fresh = scan.adding(obj("text" to "Revised"))
        store.replace(
            bundle(fresh).put("equipment_model_id", "other"),
            "other",
            "Other",
            refused.revision,
        )
        val late = store.replace(bundle(text, scan), unit.model, unit.name, first.revision)
        assertEquals(listOf(text.id), late.index.pages(unit.model).map { it.id })
        assertEquals("Revised", late.index.pages("other").single().str("text"))
    }
}
