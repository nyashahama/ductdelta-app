package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class ManualStatusTests {
    @Test
    fun onlyAConfirmedEmptyListMeansNoCompanyManuals() {
        assertEquals(ManualPresence.EMPTY, manualPresence(obj("items" to JSONArray())))
        assertEquals(
            ManualPresence.PROCESSING,
            manualPresence(
                obj("items" to JSONArray().put(obj("id" to "p", "status" to "processing")))
            ),
        )
        assertEquals(
            ManualPresence.PRESENT,
            manualPresence(obj("items" to JSONArray().put(obj("id" to "p", "status" to "ready")))),
        )
        for (value in
            listOf(
                obj(),
                obj("items" to "invalid"),
                obj("items" to JSONArray().put(obj())),
                obj("items" to JSONArray(), "next_cursor" to "later"),
            )) {
            assertEquals(ManualPresence.UNKNOWN, manualPresence(value))
        }
        assertTrue(validManualQuery("7"))
        assertTrue(validManualQuery("𝒜".repeat(300)))
        assertFalse(validManualQuery(" "))
        assertFalse(validManualQuery("0".repeat(301)))
    }

    @Test
    fun lookupUsesCurrentAccountAndThePublicUploadLinkCarriesNoContext() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        assertNull(work.manualUpload)
        api.request = { path, _ ->
            assertEquals("/library/contact", path)
            obj("name" to "Dana", "role" to "lead")
        }
        assertTrue(work.manualAdvice().contains("Dana"))
        api.request = { _, _ -> obj("name" to "Not authorized", "role" to "tech") }
        val fallback = work.manualAdvice()
        assertFalse(fallback.contains("Not authorized"))
        api.request = { _, _ -> throw IOException() }
        assertEquals(fallback, work.manualAdvice())
        for (role in listOf("lead", "admin")) {
            val manager = api.restore("manager", role)
            assertEquals(api.origin + "/admin/documents/new", manager.manualUpload)
        }
    }

    @Test
    fun theJobIndicatesExactlyWhichPagesCanBeRead() {
        val asset = obj("id" to "a", "equipment_model_id" to "m", "has_manuals" to true)
        var state = ManualState(revision = 1)
        assertEquals("No pages saved", state.summary(asset))
        val base =
            obj(
                "document_id" to "d",
                "document_title" to "Aero",
                "text" to "Operating limits",
                "warnings" to JSONArray(),
            )
        val page = base.adding(obj("id" to "one", "number" to 1))
        val scan =
            base.adding(
                obj("id" to "two", "number" to 2, "image_url" to "https://images.example.test/page")
            )
        fun save(vararg pages: Record) =
            ManualIndex()
                .accept(
                    obj(
                        "pages" to JSONArray(pages.toList()),
                        "equipment_model_id" to "m",
                        "fault_codes" to JSONArray(),
                        "parts" to JSONArray(),
                    ),
                    "m",
                    "Aero",
                )
        state = state.copy(index = save(page))
        assertEquals("Text saved", state.summary(asset))
        state = state.copy(index = save(page, scan))
        assertEquals("Text saved · Scan needs a connection", state.summary(asset))
        state = state.copy(available = setOf("two"))
        assertEquals("Text and scans saved", state.summary(asset))
        state = state.copy(changed = setOf("a"))
        assertEquals("Check manual match", state.summary(asset))
        assertEquals("No matching manual", state.summary(asset.adding(obj("has_manuals" to false))))
        assertNull(ManualState().summary(asset))
    }
}
