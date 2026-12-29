package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class UnitManualTests {
    private val asset =
        obj(
            "id" to "a",
            "version" to 1,
            "has_manuals" to true,
            "equipment_model_id" to "m",
            "model_text" to "AR-48",
        )
    private val unit = ManualUnit("a", "m", "AR-48")
    private val route = Route(Page.LIBRARY, "a", "m")
    private val bundle =
        obj(
            "equipment_model_id" to "m",
            "fault_codes" to JSONArray(),
            "parts" to JSONArray(),
            "pages" to
                JSONArray()
                    .put(
                        obj(
                            "id" to "p",
                            "document_id" to "d",
                            "document_title" to "AR-48",
                            "number" to 1,
                            "text" to "Check the model",
                            "warnings" to JSONArray(),
                        )
                    ),
        )

    @Test
    fun theUnitActionCannotBecomeACompanySearch() = runBlocking {
        assertEquals(route, unitManualRoute("a", asset))
        assertNull(unitManualRoute("b", asset))
        for (edit in
            listOf(
                obj("equipment_model_id" to ""),
                obj("equipment_model_id" to "a/b"),
                obj("has_manuals" to false),
            )) {
            assertNull(unitManualRoute("a", asset.adding(edit)))
        }
        assertNull(unitManualRoute("a", obj("id" to "a", "equipment_model_id" to "m")))
        val work = ServiceStub().restore()
        assertNull(work.linkedManual(route))
        work.store("/assets/a", asset)
        assertEquals(unit, work.linkedManual(route))
        assertNull(work.linkedManual(Route(Page.LIBRARY, "a", "other")))
        work.store("/assets/a", asset.adding(obj("version" to 2, "has_manuals" to false)))
        assertNull(work.linkedManual(route))
    }

    @Test
    fun onlyAFreshMatchRestoresTheUnitAfterRestart() = runBlocking {
        val api = ServiceStub()
        var work = api.restore()
        api.request = { _, _ -> bundle }
        work.manuals.fetch(unit, work)
        for (status in listOf(0, 403, 404, 410)) {
            api.request = { _, _ ->
                if (status > 0) throw ServiceError(status, "Gone")
                obj("pages" to JSONArray(), "fault_codes" to JSONArray(), "parts" to JSONArray())
            }
            assertTrue(runCatching { work.manuals.fetch(unit, work) }.isFailure)
            assertTrue(unit.id in work.manuals.state.changed)
            work = api.restore()
            work.manuals.load()
            assertEquals(setOf("a"), work.manuals.state.changed)
            assertTrue(work.manuals.state.complete("m"))
            api.request = { _, _ -> bundle }
            work.manuals.fetch(ManualUnit("b", "m", "AR-48"), work)
            assertTrue(unit.id in work.manuals.state.changed)
            work.manuals.fetch(unit, work)
            assertTrue(work.manuals.state.changed.isEmpty())
        }
        api.request = { _, _ -> throw IOException() }
        assertTrue(runCatching { work.manuals.fetch(unit, work) }.isFailure)
        assertTrue(work.manuals.state.changed.isEmpty())
        assertTrue(work.manuals.state.complete("m"))
    }
}
