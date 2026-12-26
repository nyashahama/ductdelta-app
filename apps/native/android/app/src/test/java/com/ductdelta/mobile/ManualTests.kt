package com.ductdelta.mobile

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class ManualTests {
    private val model = "m1"
    private val page = obj("id" to "p1","document_id" to "doc","document_title" to "Aero Handbook","number" to 1,"kind" to "wiring",
        "image_url" to "https://files.example.test/temporary","text" to "Power supply","warnings" to JSONArray(listOf("Isolate power.")))
    private val part = obj("id" to "x","page_id" to "p1","document_id" to "doc","page_number" to 1,"part_number" to "AR-101","description" to "Fan")
    private val code = obj("id" to "c","page_id" to "p1","document_id" to "doc","page_number" to 1,"code" to "A1","meaning" to "Supply",
        "probable_causes" to JSONArray(listOf("Disconnect")))
    private fun bundle(model:String, pages:List<Record>) = obj("equipment_model_id" to model,"pages" to JSONArray(pages),
        "parts" to JSONArray(if (pages.isEmpty()) emptyList() else listOf(part)),
        "fault_codes" to JSONArray(if (pages.isEmpty()) emptyList() else listOf(code)))
    @Test fun assignedUnitUsesTheLatestRevisions() {
        val asset = obj("id" to "asset","equipment_model_id" to "A","version" to 1)
        val job = obj("id" to "work","status" to "open","assigned_to" to "tech","asset_id" to "asset","version" to 1,"details" to obj("asset" to asset))
        val newer = job.adding(obj("id" to "second","status" to "closed","details" to obj("asset" to asset.adding(obj("equipment_model_id" to "B","version" to 2)))))
        assertEquals(listOf("B"),manualAssignments(listOf(job,newer),"tech").map { it.model })
        val reassigned = job.adding(obj("version" to 2,"assigned_to" to "someone"))
        assertTrue(manualAssignments(listOf(reassigned,job),"tech").isEmpty())
        assertTrue(manualAssignments(listOf(job,job.adding(obj("status" to "cancelled","version" to 2))),"tech").isEmpty())
    }
    @Test fun refreshReplacesOneModelAndPreservesSharedPages() {
        val second = page.adding(obj("id" to "p2","number" to 2))
        val first = ManualIndex().accept(bundle(model,listOf(page,second)),model,"Aero AR")
        assertTrue(first.page("p1").str("image_url").isEmpty())
        assertEquals(listOf("Isolate power."),first.page("p1").strings("warnings"))
        assertEquals(listOf("x"),first.matches(model,"fan","parts").map { it.id })
        assertEquals(listOf("c"),first.matches(model,"DISCONNECT","fault_table").map { it.id })
        assertEquals(2,first.matches(model,"supply","wiring").size)
        assertTrue(first.matches("m2","power","").isEmpty())
        assertEquals("p2",first.neighbour("p1",1)?.id)
        val shared = first.accept(bundle("m2",listOf(page)), "m2","Other")
        assertEquals(1,shared.matches("","AR-101","").size)
        val newest = shared.accept(bundle(model,emptyList()),model,"Aero AR")
        assertTrue(newest.matches(model,"fan","").isEmpty())
        assertEquals("p1",newest.page("p1").id)
        assertEquals(0,newest.page("p2").length())
        assertNull(newest.neighbour("p1",1))
        assertTrue(newest.removing("p1").matches("","fan","").isEmpty())
    }
    @Test fun rejectSubstitutedModelsReferencesAndAmbiguousPageNumbers() {
        val original = bundle(model,listOf(page))
        for (bad in listOf(original.adding(obj("equipment_model_id" to "another")),
            original.adding(obj("parts" to JSONArray(listOf(part.adding(obj("page_number" to 2)))))),
            original.adding(obj("fault_codes" to JSONArray(listOf(code.adding(obj("document_id" to "other")))))),
            bundle(model,listOf(page,page.adding(obj("id" to "p2")))),bundle(model,listOf(page,page.adding(obj("number" to 3)))))) {
            assertThrows(ServiceError::class.java) { ManualIndex().accept(bad,model,"Aero") }
        }
        val extra = page.adding(obj("id" to "p3","number" to 3))
        val other = page.adding(obj("id" to "p2","document_id" to "other","number" to 2))
        val index = ManualIndex().accept(bundle(model,listOf(extra,other,page)),model,"Aero")
        assertNull(index.neighbour("p1",1))
        assertNull(index.neighbour("p3",-1))
        assertEquals(listOf("p1","p3"),index.pages(model,"doc").map { it.id })
        assertNull(index.exact(model,"doc",2))
    }
    @Test fun storageRechecksFilesAfterRestartAndRetainsTextWhenAScanWillNotFit() {
        val storage = MemoryStore()
        val png = java.util.Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
        val store = ManualStore(storage,"demo",png.size)
        val other = page.adding(obj("id" to "p2","number" to 2))
        val text = store.replace(bundle(model,listOf(page,other)),model,"Aero")
        assertFalse(text.complete(model))
        assertFalse("p1" in store.install("p1",byteArrayOf(0,1),emptySet()).available)
        assertTrue("p1" in store.install("p1",png,emptySet()).available)
        assertFalse("p2" in store.install("p2",png,setOf(model)).available)
        assertArrayEquals(png,store.read("p1"))
        assertTrue("p2" in store.install("p2",png,emptySet()).available)
        assertNull(store.read("p1"))
        store.close()
        assertThrows(java.util.concurrent.CancellationException::class.java) { store.read("p2") }
        val again = ManualStore(storage,"demo")
        assertEquals(setOf("p2"),again.load().available)
        val copy = again.replace(bundle(model,listOf(page)),model,"Aero")
        assertTrue(copy.available.isEmpty())
        assertNull(again.read("p2"))
        assertTrue(again.install("p1",png,emptySet()).complete(model))
        storage.records.entries.removeAll { it.value.contentEquals(png) }
        val missing = ManualStore(storage,"demo").load()
        assertFalse(missing.complete(model))
        assertEquals("Power supply",missing.index.page("p1").str("text"))
    }
    @Test fun reserveBeforeWritingAndNeverEvictProtectedScans() {
        val scans = listOf(Scan("b",4,2),Scan("a",4,2),Scan("c",2,1))
        assertEquals(listOf("a"),scanEvictions(scans,4,setOf("c"),10))
        assertEquals(listOf("a","b"),scanEvictions(scans,5,setOf("c"),10))
        assertNull(scanEvictions(scans,9,setOf("c"),10))
        assertNull(scanEvictions(scans,0,emptySet(),10))
    }
}
