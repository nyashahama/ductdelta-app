import XCTest

@testable import FieldKit

final class UnitConflictTests: XCTestCase {
    let entered: Record = [
        "id": uuid7(), "site_id": uuid7(), "manufacturer_text": "STELLAR", "model_text": "S10", "serial": "é-301",
    ]
    let other: Record = [
        "id": uuid7(), "site_id": uuid7(), "site_name": "Ridge", "site_address": "13 Bay Street",
        "manufacturer_text": "Stellar", "model_text": "S20", "serial": "é-301", "version": 2, "site_version": 1,
        "voltage": "240", "refrigerant": "R32", "nameplate_photo_key": "private", "external_ref": "secret",
        "description": "customer details",
    ]
    func testImportsOnlyTheCheckedUnitAndDiscardsMalformedAddresses() throws {
        func restored(_ detail: Record) throws -> Record {
            let row: Record = [
                "id": uuid7(), "resource_id": uuid7(), "method": "POST", "path": "/v1/assets",
                "status": "needs_attention", "last_status_code": "409",
                "body_json": String(decoding: try JSONSerialization.data(withJSONObject: entered), as: UTF8.self),
                "server_current": String(
                    decoding: try JSONSerialization.data(withJSONObject: detail), as: UTF8.self),
            ]
            return try XCTUnwrap(EarlierWork([row], []).changes.first)
        }
        let result = try restored(other)
        XCTAssertEqual(result.obj("existing_unit").str("site_name"), "Ridge")
        XCTAssertNil(result.obj("existing_unit")["external_ref"])
        XCTAssertNil(result["server_current"])
        XCTAssertNil(try restored(other.adding(["site_address": ["private"]]))["existing_unit"])
        XCTAssertNil(try restored(other.adding(["manufacturer_text": "Other"]))["existing_unit"])
    }
    func testVerifiesDuplicateIdentityBeforeKeepingComparableFields() {
        let job = uuid7()
        let row = change(job, "/assets", entered)
        func failed(_ current: Record, _ row: Record, _ code: String = "conflict", _ status: Int = 409) -> Record {
            reconcile(
                [row],
                [["id": row.id, "status": 409, "problem": ["code": code, "status": status, "current": current]]])[0]
        }
        let duplicate = failed(other, row).obj("existing_unit")
        XCTAssertEqual(duplicate.id, other.id)
        XCTAssertEqual(duplicate.str("model_text"), "S20")
        XCTAssertEqual(duplicate.str("site_address"), "13 Bay Street")
        XCTAssertEqual(duplicate.str("serial"), "é-301")
        XCTAssertEqual(duplicate.int("site_version"), 1)
        XCTAssertNil(duplicate["nameplate_photo_key"])
        XCTAssertNil(duplicate["description"])
        XCTAssertNil(duplicate["external_ref"])
        for change: Record in [
            ["id": entered.id], ["manufacturer_text": "Stella"], ["serial": "É-301"], ["serial": "e\u{301}-301"],
            ["site_name": " "], ["site_id": "X"], ["site_version": 0], ["version": true], ["refused": true],
            ["tenant_id": "other"], ["voltage": 23],
        ] {
            XCTAssertNil(failed(other.adding(change), row)["existing_unit"])
        }
        for bad in [
            change(job, "/jobs", entered), change(job, "/assets", entered, method: "PATCH"),
            change(job, "/assets", entered.adding(["serial": ""])),
        ] {
            XCTAssertNil(failed(other, bad)["existing_unit"])
        }
        let stale = row.adding(["existing_unit": other])
        XCTAssertNil(failed(other, stale, "idempotency_mismatch")["existing_unit"])
        XCTAssertNil(failed(other, stale, "conflict", 412)["existing_unit"])
        XCTAssertNil(failed([:], stale)["existing_unit"])
    }
}
