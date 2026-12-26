package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class EditReceiptTests {
    private val source =
        obj(
            "id" to "fix",
            "job_id" to "job",
            "asset_id" to "unit",
            "session_id" to "visit",
            "version" to 3,
        )
    private val patch = obj("action" to "Replaced belt")

    @Test
    fun onlyTheSubmittedReportAndNextRevisionCanConfirmAnEdit() {
        val original = change("fix", "/fix-records/fix", patch, "PATCH", 3)
        val edit = original.adding(obj("edit_source" to source))
        val reply = source.adding(patch).adding(obj("root_cause" to "Worn belt", "version" to 4))
        assertTrue(validReceipt(edit, reply))
        assertFalse(validReceipt(original, reply))
        for (name in listOf("id", "job_id", "asset_id", "session_id")) {
            assertFalse(name, validReceipt(edit, reply.adding(obj(name to "other"))))
            assertFalse(name, validReceipt(edit, reply.adding(obj(name to JSONObject.NULL))))
        }
        for (version in listOf(2, 3, 5)) {
            assertFalse(validReceipt(edit, reply.adding(obj("version" to version))))
        }
        for (field in
            listOf(
                "if_match" to "3",
                "if_match" to "\"2\"",
                "method" to "POST",
                "resource_id" to "other",
                "path" to "/v1/fix-records/fix/review",
            )) {
            assertFalse(validReceipt(edit.adding(obj(field)), reply))
        }
    }

    @Test
    fun manualEditsBindAnExplicitlyAbsentVisit() {
        val manual = source.adding(obj("notes" to "Private notes"))
        manual.remove("session_id")
        val edit = editChange(manual, patch)
        assertSame(JSONObject.NULL, edit.obj("edit_source").get("session_id"))
        assertFalse(edit.obj("edit_source").has("notes"))
        val reply = manual.adding(patch).adding(obj("root_cause" to "Worn belt", "version" to 4))
        assertTrue(validReceipt(edit, reply))
        assertTrue(validReceipt(edit, reply.adding(obj("session_id" to JSONObject.NULL))))
        for (value in listOf("visit", "", false)) {
            assertFalse(validReceipt(edit, reply.adding(obj("session_id" to value))))
        }
        assertTrue(
            runCatching { editChange(manual.adding(obj("session_id" to false)), patch) }.isFailure
        )
        assertTrue(runCatching { bindEditSource(edit, source) }.isFailure)
    }

    @Test
    fun mismatchedReceiptPreservesOriginalEditAndCacheAcrossRestarts() = runBlocking {
        val path = "/fix-records/fix"
        val report = source.adding(obj("root_cause" to "Worn belt", "action" to "Inspected"))
        val valid = report.adding(patch).adding(obj("version" to 4))
        // Include a change saved before report identity was recorded locally.
        for (edit in listOf(editChange(report, patch), change("fix", path, patch, "PATCH", 3))) {
            val api = ServiceStub()
            val work = api.restore()
            work.store(path, report)
            work.enqueue(listOf(edit))
            var reply = valid.adding(obj("asset_id" to "another"))
            api.request = { request, body ->
                assertEquals("/sync", request)
                val sent = requireNotNull(body).rows("mutations").single()
                assertFalse(sent.has("edit_source"))
                assertEquals(1, sent.obj("body").length())
                assertEquals("Replaced belt", sent.obj("body").str("action"))
                assertEquals(edit.id, sent.str("idempotency_key"))
                obj(
                    "results" to
                        JSONArray().put(obj("id" to edit.id, "status" to 200, "body" to reply))
                )
            }
            work.sync()
            val restored = api.restore()
            assertEquals("unit", restored.queue.single().obj("edit_source").str("asset_id"))
            assertEquals("Inspected", restored.cached(path).str("action"))
            reply = valid
            restored.sync()
            assertTrue(restored.queue.isEmpty())
            assertEquals("Replaced belt", restored.cached(path).str("action"))
        }
    }

    @Test
    fun missingSourceRequiresAnExactOriginalBeforeAnyReplay() = runBlocking {
        val path = "/fix-records/fix"
        for (scenario in listOf("valid", "wrong", "denied", "unknown", "tenant")) {
            val api = ServiceStub()
            val work = api.restore()
            val edit = change("fix", path, patch, "PATCH", 3)
            work.enqueue(listOf(edit))
            val seen = mutableListOf<String>()
            api.request = { target, body ->
                seen.add(target)
                if (target == path) {
                    when (scenario) {
                        "denied" -> throw ServiceError(403, "Access denied")
                        "unknown" -> throw ServiceError(503, "Down")
                        "tenant" -> source.adding(obj("tenant_id" to "other"))
                        "wrong" -> source.adding(obj("version" to 4))
                        else -> source
                    }
                } else {
                    val sent = requireNotNull(body).rows("mutations").single()
                    assertEquals(edit.id, sent.id)
                    assertFalse(sent.has("edit_source"))
                    obj("results" to JSONArray())
                }
            }
            try {
                work.sync()
            } catch (e: Exception) {
                assertEquals("unknown", scenario)
            }
            assertEquals(if (scenario == "valid") listOf(path, "/sync") else listOf(path), seen)
            val row = api.restore().queue.single()
            assertEquals(edit.id, row.id)
            assertEquals(scenario in listOf("valid", "unknown"), row.str("error").isEmpty())
            assertEquals(if (scenario == "valid") "fix" else "", row.obj("edit_source").id)
            assertEquals(0, work.cached(path).length())
        }
    }

    @Test
    fun legacyEditNeverRebasesOntoLaterCachedReport() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val edit = change("fix", "/fix-records/fix", patch, "PATCH", 3)
        work.store("/fix-records/fix", source.adding(obj("version" to 4)))
        work.enqueue(listOf(edit))
        api.request = { _, _ -> error("Unverified edit was sent") }
        work.sync()
        val pending = api.restore().queue.single()
        assertEquals(edit.id, pending.id)
        assertEquals("\"3\"", pending.str("if_match"))
        assertTrue(pending.str("error").isNotEmpty())
        assertFalse(pending.has("edit_source"))
    }
}
