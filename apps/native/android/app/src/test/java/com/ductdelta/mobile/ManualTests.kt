package com.ductdelta.mobile

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class ManualTests {
    private val model = "m1"
    private val page =
        obj(
            "id" to "p1",
            "document_id" to "doc",
            "document_title" to "Aero Handbook",
            "number" to 1,
            "kind" to "wiring",
            "image_url" to "https://files.example.test/temporary",
            "text" to "Power supply",
            "warnings" to JSONArray(listOf("Isolate power.")),
        )
    private val part =
        obj(
            "id" to "x",
            "page_id" to "p1",
            "document_id" to "doc",
            "page_number" to 1,
            "part_number" to "AR-101",
            "description" to "Fan",
        )
    private val code =
        obj(
            "id" to "c",
            "page_id" to "p1",
            "document_id" to "doc",
            "page_number" to 1,
            "code" to "A1",
            "meaning" to "Supply",
            "probable_causes" to JSONArray(listOf("Disconnect")),
        )

    private fun bundle(model: String, pages: List<Record>) =
        obj(
            "equipment_model_id" to model,
            "pages" to JSONArray(pages),
            "parts" to JSONArray(if (pages.isEmpty()) emptyList() else listOf(part)),
            "fault_codes" to JSONArray(if (pages.isEmpty()) emptyList() else listOf(code)),
        )

    @Test
    fun restoreCentersTheResultAboveTheShortcutAndTabs() {
        // Android 8 placed the Specifications heading just inside the list
        // while the page number was entirely covered by the active visit.
        val row = ManualRowPosition(840, 150)
        assertEquals(615, row.scrollOffset(600, 900))
        assertEquals(665, row.scrollOffset(500, 900))
        assertEquals(0, ManualRowPosition(24, 80).scrollOffset(600, 900))
        assertEquals(900, ManualRowPosition(1320, 160).scrollOffset(600, 900))
    }

    @Test
    fun restoreStartsWithTheHeadingWhenEnlargedTextOverflows() {
        val row = ManualRowPosition(670, 760)
        assertEquals(670, row.scrollOffset(460, 1700))
        assertEquals(0, row.scrollOffset(1300, 0))
        assertNull(row.scrollOffset(0, 1700))
        assertNull(row.scrollOffset(460, Int.MAX_VALUE))
        assertNull(ManualRowPosition(670, 0).scrollOffset(460, 1700))
    }

    @Test
    fun returnToTheSelectedManualResultOnASharedPage() {
        val rows = listOf(page, part, code)
        val selected = manualResultKey(part)
        assertEquals(1, manualResultIndex(rows, selected))
        assertEquals(2, manualResultIndex(listOf(code, page, part), selected))
        assertNull(manualResultIndex(listOf(code, page), selected))
        assertNull(manualResultIndex(listOf(part.adding(obj("page_id" to "moved"))), selected))
        assertNull(manualResultIndex(rows, ""))
        assertEquals("", manualResultKey(obj()))
    }

    @Test
    fun manualLabelsKeepThePageNumberAndDistinguishAMatchFromTheIndex() {
        val spec = page.adding(obj("kind" to "spec"))
        val saved = ManualReference(spec, inBook = true, status = "Text saved")
        assertEquals("Specifications", saved.title)
        assertEquals("Page 1 · Text saved", saved.locator)
        assertEquals("", saved.source)
        val hit = ManualReference(spec, inBook = false, status = "")
        assertEquals("Aero Handbook", hit.source)
        assertEquals("Page 1", hit.locator)
        val fault = code.adding(obj("document_title" to "Code guide", "kind" to "fault_table"))
        val result = ManualReference(fault, inBook = false, status = "Saved")
        assertEquals("A1", result.title)
        assertEquals("Page 1 · Fault codes · Saved", result.locator)
        assertEquals("Code guide", result.source)
        val partID = part.adding(obj("part_number" to "000-4.A"))
        assertEquals("000-4.A", ManualReference(partID, inBook = false, status = "").title)
        val general =
            ManualReference(page.adding(obj("kind" to "other")), inBook = true, status = "Saved")
        assertEquals("Page 1", general.title)
        assertEquals("Saved", general.locator)
    }

    @Test
    fun assignedUnitUsesTheLatestRevisions() {
        val asset = obj("id" to "asset", "equipment_model_id" to "A", "version" to 1)
        val job =
            obj(
                "id" to "work",
                "status" to "open",
                "assigned_to" to "tech",
                "asset_id" to "asset",
                "version" to 1,
                "details" to obj("asset" to asset),
            )
        val newer =
            job.adding(
                obj(
                    "id" to "second",
                    "status" to "closed",
                    "details" to
                        obj(
                            "asset" to
                                asset.adding(obj("equipment_model_id" to "B", "version" to 2))
                        ),
                )
            )
        assertEquals(listOf("B"), manualAssignments(listOf(job, newer), "tech").map { it.model })
        val reassigned = job.adding(obj("version" to 2, "assigned_to" to "someone"))
        assertTrue(manualAssignments(listOf(reassigned, job), "tech").isEmpty())
        assertTrue(
            manualAssignments(
                    listOf(job, job.adding(obj("status" to "cancelled", "version" to 2))),
                    "tech",
                )
                .isEmpty()
        )
    }

    @Test
    fun refreshReplacesOneModelAndPreservesSharedPages() {
        val second = page.adding(obj("id" to "p2", "number" to 2))
        val first = ManualIndex().accept(bundle(model, listOf(page, second)), model, "Aero AR")
        assertTrue(first.page("p1").str("image_url").isEmpty())
        assertEquals(listOf("Isolate power."), first.page("p1").strings("warnings"))
        assertTrue(first.matches(model, "fan", "parts").isEmpty())
        assertTrue(first.matches(model, "DISCONNECT", "fault_table").isEmpty())
        assertEquals(listOf("x"), first.matches(model, "fan", "wiring").map { it.id })
        assertEquals(listOf("c"), first.matches(model, "DISCONNECT", "wiring").map { it.id })
        assertEquals(
            listOf("c", "p1", "p2"),
            first.matches(model, "supply", "wiring").map { it.id },
        )
        assertTrue(first.matches("m2", "power", "").isEmpty())
        assertEquals("p2", first.neighbour("p1", 1)?.id)
        val shared = first.accept(bundle("m2", listOf(page)), "m2", "Other")
        assertEquals(1, shared.matches("", "AR-101", "").size)
        val newest = shared.accept(bundle(model, emptyList()), model, "Aero AR")
        assertTrue(newest.matches(model, "fan", "").isEmpty())
        assertEquals("p1", newest.page("p1").id)
        assertEquals(0, newest.page("p2").length())
        assertNull(newest.neighbour("p1", 1))
        assertTrue(newest.removing("p1").matches("", "fan", "").isEmpty())
    }

    @Test
    fun searchUsesCurrentSourcePageAcrossSharedModelsAndDocuments() {
        val extra = page.adding(obj("id" to "p2", "document_id" to "extra"))
        val source =
            bundle(model, listOf(page, extra))
                .adding(
                    obj(
                        "parts" to
                            JSONArray(
                                listOf(
                                    part,
                                    part.adding(
                                        obj(
                                            "id" to "y",
                                            "page_id" to "p2",
                                            "document_id" to "extra",
                                        )
                                    ),
                                )
                            ),
                        "fault_codes" to
                            JSONArray(
                                listOf(
                                    code,
                                    code.adding(
                                        obj(
                                            "id" to "d",
                                            "page_id" to "p2",
                                            "document_id" to "extra",
                                        )
                                    ),
                                )
                            ),
                    )
                )
        val first = ManualIndex().accept(source, model, "Aero")
        val revised = page.adding(obj("kind" to "procedure", "document_title" to "Revised"))
        val saved = first.accept(bundle("m2", listOf(revised)), "m2", "Other")
        val index = ManualIndex(saved.snapshot)
        assertEquals(
            listOf("d", "p2"),
            index.matches("", "supply", "wiring", "extra").map { it.id },
        )
        assertTrue(index.matches("m2", "fan", "", "extra").isEmpty())
        assertTrue(index.matches(model, "fan", "wiring", "doc").isEmpty())
        val hit = index.matches(model, "fan", "procedure", "doc").single()
        assertEquals("x", hit.id)
        assertEquals("procedure", hit.str("kind"))
        assertEquals("Revised", hit.str("document_title"))
        assertEquals(listOf("c"), index.matches(model, "A1", "procedure", "doc").map { it.id })
    }

    @Test
    fun exactIdentifiersPrecedeMentionsAndPagesStayInTheFirstBatch() {
        val mentions =
            (1..25).map {
                code.adding(obj("id" to "f$it", "code" to "0$it-A1", "meaning" to "Check AR-101"))
            }
        val partial = part.adding(obj("id" to "y", "part_number" to "0-AR-101"))
        val source =
            bundle(model, listOf(page.adding(obj("text" to "AR-101 fan"))))
                .adding(
                    obj(
                        "fault_codes" to JSONArray(mentions + code),
                        "parts" to JSONArray(listOf(partial, part)),
                    )
                )
        val index = ManualIndex().accept(source, model, "Aero")
        assertEquals("c", index.matches(model, "a1", "").first().id)
        val matches = index.matches(model, " ar-101 ", "")
        assertEquals("x", matches.first().id)
        assertEquals(listOf("y", "p1"), matches.drop(21).take(2).map { it.id })
        assertEquals(28, matches.map { it.id }.toSet().size)
    }

    @Test
    fun lateMatchPreviewKeepsCompletePartNumberAndLeavesSavedTextAlone() {
        val text =
            "Earlier section. ".repeat(12) + "LPS-0042 pressure switch.\n003-420 inlet  sensor."
        val index =
            ManualIndex()
                .accept(bundle(model, listOf(page.adding(obj("text" to text)))), model, "Aero")
        val hit = index.matches(model, "420", "wiring").single()
        assertEquals("003-420 inlet sensor.", hit.str("snippet"))
        assertTrue(hit.str("text").isEmpty())
        assertEquals(text, index.page("p1").str("text"))
    }

    @Test
    fun rejectSubstitutedModelsReferencesAndAmbiguousPageNumbers() {
        val original = bundle(model, listOf(page))
        for (bad in
            listOf(
                original.adding(obj("equipment_model_id" to "another")),
                original.adding(
                    obj("parts" to JSONArray(listOf(part.adding(obj("page_number" to 2)))))
                ),
                original.adding(
                    obj(
                        "fault_codes" to
                            JSONArray(listOf(code.adding(obj("document_id" to "other"))))
                    )
                ),
                bundle(model, listOf(page, page.adding(obj("id" to "p2")))),
                bundle(model, listOf(page, page.adding(obj("number" to 3)))),
            )) {
            assertThrows(ServiceError::class.java) { ManualIndex().accept(bad, model, "Aero") }
        }
        val extra = page.adding(obj("id" to "p3", "number" to 3))
        val other = page.adding(obj("id" to "p2", "document_id" to "other", "number" to 2))
        val index = ManualIndex().accept(bundle(model, listOf(extra, other, page)), model, "Aero")
        assertNull(index.neighbour("p1", 1))
        assertNull(index.neighbour("p3", -1))
        assertEquals(listOf("p1", "p3"), index.pages(model, "doc").map { it.id })
        assertNull(index.exact(model, "doc", 2))
    }

    @Test
    fun storageRechecksFilesAfterRestartAndRetainsTextWhenAScanWillNotFit() {
        val storage = MemoryStore()
        val png =
            java.util.Base64.getDecoder()
                .decode(
                    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
                )
        val store = ManualStore(storage, "demo", png.size)
        val other = page.adding(obj("id" to "p2", "number" to 2))
        val text = store.replace(bundle(model, listOf(page, other)), model, "Aero")
        assertFalse(text.complete(model))
        assertFalse("p1" in store.install("p1", byteArrayOf(0, 1), emptySet()).available)
        assertTrue("p1" in store.install("p1", png, emptySet()).available)
        assertFalse("p2" in store.install("p2", png, setOf(model)).available)
        assertArrayEquals(png, store.read("p1"))
        assertTrue("p2" in store.install("p2", png, emptySet()).available)
        assertNull(store.read("p1"))
        store.close()
        assertThrows(java.util.concurrent.CancellationException::class.java) { store.read("p2") }
        val again = ManualStore(storage, "demo")
        assertEquals(setOf("p2"), again.load().available)
        val copy = again.replace(bundle(model, listOf(page)), model, "Aero")
        assertTrue(copy.available.isEmpty())
        assertNull(again.read("p2"))
        assertTrue(again.install("p1", png, emptySet()).complete(model))
        storage.records.entries.removeAll { it.value.contentEquals(png) }
        val missing = ManualStore(storage, "demo").load()
        assertFalse(missing.complete(model))
        assertEquals("Power supply", missing.index.page("p1").str("text"))
    }

    @Test
    fun reserveBeforeWritingAndNeverEvictProtectedScans() {
        val scans = listOf(Scan("b", 4, 2), Scan("a", 4, 2), Scan("c", 2, 1))
        assertEquals(listOf("a"), scanEvictions(scans, 4, setOf("c"), 10))
        assertEquals(listOf("a", "b"), scanEvictions(scans, 5, setOf("c"), 10))
        assertNull(scanEvictions(scans, 9, setOf("c"), 10))
        assertNull(scanEvictions(scans, 0, emptySet(), 10))
    }
}
