import XCTest

@testable import FieldKit

final class SupplyRowsTests: XCTestCase {
    func testReportShowsWholeAndFractionalQuantitiesWithoutLosingZero() {
        XCTAssertEqual(reportPart(["part_number": "FL-12", "quantity": 1.0]), "FL-12 · Quantity 1")
        XCTAssertEqual(reportPart(["description": "Tube", "quantity": 1.25]), "Tube · Quantity 1.25")
        let gas: Record = ["refrigerant": "R-410A", "recovered_lb": 0.0, "charged_lb": 2.75]
        XCTAssertEqual(reportGas(gas), "R-410A · Recovered 0 lb · Charged 2.75 lb")
    }

    func testReportNeverTreatsMissingOrMalformedAmountsAsZero() {
        XCTAssertEqual(reportPart(["part_number": "FL-12"]), "FL-12 · Quantity unavailable")
        XCTAssertEqual(reportPart(["description": "Tube", "quantity": true]), "Tube · Quantity unavailable")
        let gas: Record = ["refrigerant": "R-32", "charged_lb": "3"]
        XCTAssertEqual(reportGas(gas), "R-32 · Recovered amount unavailable · Charged amount unavailable")
    }

    func testSuggestionAddsOnlyTheSelectedDetailsAndNeedsAnExplicitQuantity() {
        var fields = SupplyRows([:]).addPart()
        XCTAssertEqual(fields, ["parts": "1", "part0": "", "desc0": "", "qty0": "1"])
        fields["part0"] = "P1"
        fields["qty0"] = "2,75"
        fields["notes"] = "  Keep  "
        let suggestion: Record = ["part_number": "P1", "description": "Fuse", "quantity": 8, "notes": "Overwrite"]
        let change = SupplyRows(fields).addPart(suggestion)
        XCTAssertEqual(change, ["parts": "2", "part1": "P1", "desc1": "Fuse", "qty1": ""])
        fields.merge(change) { _, value in value }
        XCTAssertEqual(SupplyRows(fields).warnings().map(\.field), ["qty1"])
        fields["part1"] = "P2"
        fields["qty1"] = ",25"
        XCTAssertTrue(SupplyRows(fields).warnings().isEmpty)
        XCTAssertEqual(fields["qty0"], "2,75")
        XCTAssertEqual(fields["notes"], "  Keep  ")
    }

    func testRemovalFreesCapacityWithoutReusingAnInputOrItsWarning() {
        var fields = [String: String]()
        for _ in 0..<30 { fields.merge(SupplyRows(fields).addPart()) { _, new in new } }
        for _ in 0..<5 { fields.merge(SupplyRows(fields).addGas()) { _, new in new } }
        let full = SupplyRows(fields)
        XCTAssertTrue(full.addPart().isEmpty)
        XCTAssertTrue(full.addGas().isEmpty)
        let submitted = full.warnings()
        fields["removePart0"] = "yes"
        fields["removeGas1"] = "yes"
        fields["part1"] = "Breaker"
        let room = SupplyRows(fields)
        XCTAssertEqual(room.parts, Array(1..<30))
        XCTAssertEqual(room.gas, [0, 2, 3, 4])
        fields.merge(room.addPart()) { _, new in new }
        fields.merge(room.addGas("R-410A")) { _, new in new }
        let updated = SupplyRows(fields)
        XCTAssertEqual(updated.parts.last, 30)
        XCTAssertEqual(updated.gas.last, 5)
        XCTAssertEqual(fields["type5"], "R-410A")
        XCTAssertEqual(fields["charged5"], "0")
        XCTAssertEqual(fields["recovered5"], "0")
        let remaining = updated.warnings(submitted).map(\.field)
        XCTAssertEqual(remaining.first, "part2")
        XCTAssertFalse(remaining.contains("type1"))
        XCTAssertFalse(remaining.contains("part30"))
        XCTAssertFalse(remaining.contains("charged5"))
        XCTAssertTrue(updated.warnings().map(\.field).contains("part30"))
        XCTAssertEqual(updated.warnings().last?.field, "charged5")
    }

    func testFieldSpecificCorrectionsAndServerBounds() {
        var fields = [
            "parts": "1", "part0": String(repeating: "🔧", count: 60), "desc0": String(repeating: "x", count: 200),
            "qty0": "99999999.99", "gas": "1", "type0": " r-410a ", "recovered0": "999999,99", "charged0": ".01",
        ]
        XCTAssertTrue(SupplyRows(fields).warnings().isEmpty)
        for (field, input, hint) in [
            ("part0", "  ", "part number"), ("part0", fields["part0"]! + "x", "60"),
            ("desc0", fields["desc0"]! + "x", "200"), ("desc0", "a\0b", "description"),
            ("qty0", "", "quantity"), ("qty0", "-1", "0.01"), ("qty0", "0", "0.01"),
            ("qty0", "100000000", "99,999,999.99"), ("qty0", "1e3", "decimal"),
            ("type0", "Unknown", "R-410A"), ("type0", "R" + String(repeating: "2", count: 20), "R-410A"),
            ("recovered0", "-1", "at least 0"), ("recovered0", "1000000", "999,999.99"),
            ("charged0", "", "amount"), ("charged0", "1,201", "2 decimal"),
        ] {
            var changed = fields
            changed[field] = input
            let warning = SupplyRows(changed).warnings().first
            XCTAssertEqual(warning?.field, field)
            XCTAssertTrue(warning?.message.contains(hint) == true, input)
        }
        fields["recovered0"] = "0"
        fields["charged0"] = "0,00"
        let issue = SupplyRows(fields).warnings()
        XCTAssertEqual(issue.map(\.field), ["charged0"])
        fields["recovered0"] = "0,01"
        XCTAssertTrue(SupplyRows(fields).warnings(issue).isEmpty)
    }

    func testBadCountersDoNotOverwriteWorkOrPermitAnOversizedReport() {
        // A draft may omit empty inputs. Removing a blank still frees a place.
        let sparse = ["parts": "30", "removePart1": "yes"]
        let appended = sparse.merging(SupplyRows(sparse).addPart()) { _, new in new }
        XCTAssertEqual(SupplyRows(appended).parts.last, 30)
        for input in ["-1", "bad", "999999999999999999999", "0"] {
            let rows = SupplyRows(["parts": input, "gas": input, "part0": "Saved", "type0": "R22"])
            XCTAssertEqual(rows.warnings().map(\.field), ["parts", "gas"])
            XCTAssertTrue(rows.addPart().isEmpty)
            XCTAssertTrue(rows.addGas().isEmpty)
        }
        var fields = ["parts": "31", "gas": "6"]
        for i in 0..<31 {
            fields["part\(i)"] = "P\(i)"
            fields["qty\(i)"] = "1"
        }
        for i in 0..<6 {
            fields["type\(i)"] = "R22"
            fields["charged\(i)"] = "1"
            fields["recovered\(i)"] = "0"
        }
        XCTAssertEqual(SupplyRows(fields).warnings().map(\.field), ["parts", "gas"])
        fields["removePart4"] = "yes"
        fields["removeGas4"] = "yes"
        XCTAssertTrue(SupplyRows(fields).warnings().isEmpty)
    }
}
