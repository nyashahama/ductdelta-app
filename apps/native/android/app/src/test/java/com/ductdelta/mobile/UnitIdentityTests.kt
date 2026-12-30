package com.ductdelta.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

class UnitIdentityTests {
    private val unit =
        obj(
            "site_name" to " Orchard ",
            "manufacturer_text" to " Aurora Comfort ",
            "model_text" to " AR-48TC ",
            "serial" to " AC2291047 ",
        )

    @Test
    fun distinguishesUnitsAtOneSiteAndKeepsFullDetails() {
        val identity = visitUnit(unit)
        assertEquals("Orchard", identity.title)
        assertEquals("AR-48TC · S/N AC2291047", identity.caption)
        assertEquals("Aurora Comfort AR-48TC. Serial number AC2291047", identity.spoken)
        assertEquals("Aurora Comfort AR-48TC", identity.equipment)
        assertEquals("AC2291047", identity.serial)
        assertEquals(
            "AR-48TC · S/N AC2291048",
            visitUnit(unit.adding(obj("serial" to "AC2291048"))).caption,
        )
    }

    @Test
    fun narrowVisitSeparatesTheModelAndSerialWithoutParsingEitherValue() {
        val shown = visitUnit(unit.adding(obj("model_text" to "AR-48", "serial" to "A1452")))
        assertEquals("AR-48 · S/N A1452", shown.caption)
        assertEquals("AR-48\nS/N A1452", shown.stackedCaption)
        assertEquals("Aurora Comfort AR-48. Serial number A1452", shown.spoken)
        val marked = visitUnit(unit.adding(obj("model_text" to "A · B", "serial" to "12 · 34")))
        assertEquals("A · B\nS/N 12 · 34", marked.stackedCaption)
        val single =
            listOf(obj(), obj("serial" to "09"), obj("model_text" to "C42"), unit.adding(obj("serial" to " ")))
        for (asset in single) {
            val identity = visitUnit(asset)
            assertEquals(identity.caption, identity.stackedCaption)
        }
    }

    @Test
    fun equipmentTitleNeedsOnlyTheSerial() {
        for (site in listOf(" ", " Aurora Comfort AR-48TC ")) {
            val asset = unit.adding(obj("site_name" to site))
            val identity = visitUnit(asset)
            assertEquals("Aurora Comfort AR-48TC", identity.title)
            assertEquals("S/N AC2291047", identity.caption)
            assertEquals("Serial number AC2291047", identity.spoken)
            assertEquals("", visitUnit(asset.adding(obj("serial" to " "))).caption)
        }
        assertEquals("S/N AC2291047", visitUnit(unit.adding(obj("site_name" to "AR-48TC"))).caption)
    }

    @Test
    fun longModelStillFitsWhenTheSerialIsMissing() {
        val model = "M".repeat(60)
        val identity = visitUnit(unit.adding(obj("model_text" to model, "serial" to "")))
        assertEquals("M".repeat(31) + "…", identity.caption)
        assertEquals("Aurora Comfort " + model, identity.spoken)
    }

    @Test
    fun missingFieldsLeaveNoStraySeparatorsOrSerialLabels() {
        val identity = visitUnit(unit.adding(obj("serial" to " \n")))
        assertEquals("Aurora Comfort AR-48TC", identity.caption)
        assertEquals(identity.caption, identity.spoken)
        assertEquals("S/N 09", visitUnit(obj("serial" to "09")).caption)
        val missing = visitUnit(obj())
        assertEquals("Unit to identify", missing.title)
        assertEquals("", missing.caption)
        assertEquals("", missing.spoken)
    }

    @Test
    fun onlyShortensPastTheUnicodeLimitsAndKeepsTheFullSpokenValues() {
        val model = "ABCDEFGHIJ🔧X"
        val serial = "12🔧01234567890"
        val exact = unit.adding(obj("model_text" to model, "serial" to serial))
        assertEquals("$model · S/N $serial", visitUnit(exact).caption)
        val long =
            visitUnit(unit.adding(obj("model_text" to model + "Y", "serial" to "0" + serial)))
        assertEquals("ABCDEFGHIJ🔧… · S/N …🔧01234567890", long.caption)
        assertEquals("ABCDEFGHIJ🔧…\nS/N …🔧01234567890", long.stackedCaption)
        assertEquals("Aurora Comfort ${model}Y. Serial number 0$serial", long.spoken)
        assertEquals("Aurora Comfort ${model}Y", long.equipment)
        assertEquals("0$serial", long.serial)
    }
}
