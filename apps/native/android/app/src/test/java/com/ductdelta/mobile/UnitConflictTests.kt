package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class UnitConflictTests {
    val entered =
        obj(
            "id" to uuid7(),
            "site_id" to uuid7(),
            "manufacturer_text" to "STELLAR",
            "model_text" to "S10",
            "serial" to "é-301",
        )
    val other =
        obj(
            "id" to uuid7(),
            "site_id" to uuid7(),
            "site_name" to "Ridge",
            "site_address" to "13 Bay Street",
            "manufacturer_text" to "Stellar",
            "model_text" to "S20",
            "serial" to "é-301",
            "version" to 2,
            "site_version" to 1,
            "voltage" to "240",
            "refrigerant" to "R32",
            "nameplate_photo_key" to "private",
            "external_ref" to "secret",
            "description" to "customer details",
        )

    @Test
    fun importsOnlyTheCheckedUnitAndDiscardsMalformedAddresses() {
        fun restored(detail: Record): Record {
            val row =
                obj(
                    "id" to uuid7(),
                    "resource_id" to uuid7(),
                    "method" to "POST",
                    "path" to "/v1/assets",
                    "status" to "needs_attention",
                    "last_status_code" to "409",
                    "body_json" to entered.toString(),
                    "server_current" to detail.toString(),
                )
            return EarlierWork(listOf(row), emptyList()).changes.single()
        }
        val result = restored(other)
        assertEquals("Ridge", result.obj("existing_unit").str("site_name"))
        assertFalse(result.obj("existing_unit").has("external_ref"))
        assertFalse(result.has("server_current"))
        assertFalse(
            restored(other.adding(obj("site_address" to obj("private" to true))))
                .has("existing_unit")
        )
        assertFalse(
            restored(other.adding(obj("manufacturer_text" to "Other"))).has("existing_unit")
        )
    }

    @Test
    fun verifiesDuplicateIdentityBeforeKeepingComparableFields() {
        val job = uuid7()
        val row = change(job, "/assets", entered)
        fun failed(current: Record, row: Record, code: String = "conflict", status: Int = 409) =
            reconcile(
                    listOf(row),
                    listOf(
                        obj(
                            "id" to row.id,
                            "status" to 409,
                            "problem" to
                                obj("code" to code, "status" to status, "current" to current),
                        )
                    ),
                )
                .single()
        val duplicate = failed(other, row).obj("existing_unit")
        assertEquals(other.id, duplicate.id)
        assertEquals("S20", duplicate.str("model_text"))
        assertEquals("13 Bay Street", duplicate.str("site_address"))
        assertEquals("é-301", duplicate.str("serial"))
        assertEquals(1, duplicate.int("site_version"))
        assertFalse(duplicate.has("nameplate_photo_key"))
        assertFalse(duplicate.has("description"))
        assertFalse(duplicate.has("external_ref"))
        for (item in
            listOf(
                "id" to entered.id,
                "manufacturer_text" to "Stella",
                "serial" to "É-301",
                "serial" to "e\u0301-301",
                "site_name" to " ",
                "site_id" to "X",
                "site_version" to 0,
                "version" to true,
                "refused" to true,
                "tenant_id" to "other",
                "voltage" to 23,
            )) {
            assertFalse(failed(other.adding(obj(item)), row).has("existing_unit"))
        }
        for (bad in
            listOf(
                change(job, "/jobs", entered),
                change(job, "/assets", entered, method = "PATCH"),
                change(job, "/assets", entered.adding(obj("serial" to ""))),
            )) {
            assertFalse(failed(other, bad).has("existing_unit"))
        }
        val stale = row.adding(obj("existing_unit" to other))
        assertFalse(failed(other, stale, "idempotency_mismatch").has("existing_unit"))
        assertFalse(failed(other, stale, "conflict", 412).has("existing_unit"))
        assertFalse(failed(obj(), stale).has("existing_unit"))
    }
}
