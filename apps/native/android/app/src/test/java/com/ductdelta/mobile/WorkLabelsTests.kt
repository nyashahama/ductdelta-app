package com.ductdelta.mobile

import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkLabelsTests {
    private val zone = ZoneId.of("America/New_York")
    private val unit =
        obj(
            "site_name" to "Grove Bakery",
            "site_address" to "32 Grove Street",
            "manufacturer_text" to "Aero",
            "model_text" to "AR-48",
            "serial" to "A1452",
        )

    private fun job(id: String, opened: String = "2026-11-01T05:35:12Z") =
        obj("id" to id, "opened_at" to opened, "external_ref" to "WO-1050", "asset" to unit)

    @Test
    fun dayContextExpandsOnlyAmbiguousCalls() {
        val first = job("one")
        val other = job("two").put("asset", unit.adding(obj("site_address" to "99 Grove Street")))
        val single = workLabels(listOf(first), zone)["one"]
        assertEquals("AR-48 · S/N A1452", dayContext(first, single))
        val pair = workLabels(listOf(first, other), zone)
        assertEquals("32 Grove Street · Aero AR-48 · S/N A1452", dayContext(first, pair["one"]))
        val same = workLabels(listOf(first, job("two")), zone)
        assertTrue(dayContext(first, same["one"]).contains("01:35:12 · 1 of 2"))
    }

    @Test
    fun differentOrderNumbersDoNotHideMatchingSitesOrSerialSuffixes() {
        fun order(id: String, street: String, prefix: String, second: String): Record {
            val asset = unit.adding(obj("site_address" to street, "serial" to "$prefix-123456789012"))
            return job(id, "2026-11-01T05:35:${second}Z").put("external_ref", id).put("asset", asset)
        }
        val first = order("WO-1050", "32 Grove Street", "XX", "10")
        val second = order("WO-1051", "32 Grove Street", "YY", "12")
        val third = order("WO-1052", "79 Grove Street", "XX", "12")
        val fourth = order("WO-1053", "32 Grove Street", "XX", "11")
        val labels = workLabels(listOf(first, second, third, fourth), zone)
        assertTrue(dayContext(first, labels[first.id]).contains("S/N XX-123456789012"))
        assertTrue(dayContext(second, labels[second.id]).contains("S/N YY-123456789012"))
        val spoken = dayContext(second, labels[second.id], spoken = true)
        assertTrue(spoken.contains("Serial number YY-123456789012"))
        assertTrue(spoken.contains("32 Grove Street"))
        assertTrue(labels.getValue(third.id).picker.contains("79 Grove Street"))
        assertEquals("Opened 1 Nov 2026, 01:35:10", labels[first.id]?.detail)
        assertEquals("", labels[second.id]?.detail)
        val active = dayContext(fourth, labels[fourth.id], includeAddress = false)
        assertEquals("Aero AR-48 · S/N XX-123456789012 · Opened 1 Nov 2026, 01:35:11", active)
        val site = obj("asset" to obj("site_name" to "East", "site_address" to "A St"))
        assertEquals("A St", dayContext(site, null))
    }

    @Test
    fun searchSeparatesOpeningTimesFromCompletionTimes() {
        val first = job("one").put("status", "closed").put("closed_at", "2026-11-04T20:31:58Z")
        val second = job("two").put("status", "cancelled").put("closed_at", "2026-11-04T20:31:59Z")
        val current = job("today").put("status", "in_progress")
        val labels = visitDates(listOf(first, second, current), zone)
        assertEquals("Closed 4 Nov 2026, 15:31:58", labels["one"])
        assertEquals("Cancelled 4 Nov 2026, 15:31:59", labels["two"])
        assertEquals("Opened 1 Nov 2026, 01:35", labels["today"])
        assertEquals("", visitDates(listOf(obj("id" to "j", "status" to "open")), zone)["j"])
    }

    @Test
    fun onlyExpandMatchingPickerTitlesAndOnlyTimeMatchingUnits() {
        val first = job("a")
        assertEquals(WorkLabel("", "WO-1050 · Grove Bakery"), workLabels(listOf(first), zone)["a"])
        val changed =
            mapOf("serial" to "A1453", "site_address" to "Road 5", "model_text" to "AR-60")
        for ((field, value) in changed) {
            val other = job("b").put("asset", unit.adding(obj(field to value)))
            val labels = workLabels(listOf(first, other), zone)
            assertEquals("", labels["a"]?.detail)
            assertEquals(
                "WO-1050 · Grove Bakery · 32 Grove Street · Aero AR-48 · S/N A1452",
                labels["a"]?.picker,
            )
            assertTrue(labels["b"]?.picker?.contains(value) == true)
        }
    }

    @Test
    fun scopeOpeningPrecisionAndNumberingToDisplayedTies() {
        val early = job("z").put("asset", unit.adding(obj("site_name" to " grove  BAKERY ")))
        val jobs =
            listOf(
                job("b", "2026-11-01T06:35:12.815Z"),
                job("a", "2026-11-01T06:35:12.815Z"),
                early,
                job("near", "2026-11-01T06:35:15Z"),
                job("far", "2026-11-01T06:36:10Z"),
            )
        val labels = workLabels(jobs, zone)
        assertEquals(labels, workLabels(jobs.reversed(), zone))
        assertEquals("Opened 1 Nov 2026, 01:35:12 · 1 of 3", labels["z"]?.detail)
        assertEquals("Opened 1 Nov 2026, 01:35:12 · 2 of 3", labels["a"]?.detail)
        assertTrue(labels["b"]?.picker?.endsWith("Opened 1 Nov 2026, 01:35:12 · 3 of 3") == true)
        assertEquals("Opened 1 Nov 2026, 01:35:15", labels["near"]?.detail)
        assertEquals("Opened 1 Nov 2026, 01:36", labels["far"]?.detail)
    }

    @Test
    fun historyUsesOpeningTimesWithinTheGivenCompletionGroup() {
        val first = job("a").put("closed_at", "2026-11-02T04:50:00Z")
        val other = job("b", "2026-11-01T04:00:00Z").put("closed_at", "2026-11-01T22:15:00Z")
        assertEquals(
            "Opened 1 Nov 2026, 00:00",
            workLabels(listOf(first, other), zone)["b"]?.detail,
        )
        assertEquals("", workLabels(listOf(first), zone)["a"]?.detail)
    }

    @Test
    fun unsentJobsDoNotInventAnOpeningTimeOrUseOldNestedDetails() {
        val draft =
            obj(
                "id" to "b",
                "asset" to obj("site_name" to "Grove Bakery"),
                "details" to obj("asset" to unit),
            )
        val labels = workLabels(listOf(draft, draft.adding(obj("id" to "a"))), zone)
        assertEquals("Grove Bakery · Visit 2 of 2", labels["b"]?.picker)
        assertEquals("Visit 1 of 2", labels["a"]?.detail)
    }
}
