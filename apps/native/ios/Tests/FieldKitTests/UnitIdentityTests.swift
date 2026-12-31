import XCTest

@testable import FieldKit

final class UnitIdentityTests: XCTestCase {
    private let unit: Record = [
        "site_name": " Orchard ", "manufacturer_text": " Aurora Comfort ",
        "model_text": " AR-48TC ", "serial": " AC2291047 ",
    ]

    func testDistinguishesUnitsAtOneSiteAndKeepsFullDetails() {
        let identity = visitUnit(unit)
        XCTAssertEqual(identity.title, "Orchard")
        XCTAssertEqual(identity.caption, "AR-48TC · S/N AC2291047")
        XCTAssertEqual(identity.spoken, "Aurora Comfort AR-48TC. Serial number AC2291047")
        XCTAssertEqual(identity.equipment, "Aurora Comfort AR-48TC")
        XCTAssertEqual(identity.serial, "AC2291047")
        XCTAssertEqual(visitUnit(unit.adding(["serial": "AC2291048"])).caption, "AR-48TC · S/N AC2291048")
    }

    func testNarrowVisitSeparatesTheModelAndSerialWithoutParsingEitherValue() {
        let shown = visitUnit(unit.adding(["model_text": "AR-48", "serial": "A1452"]))
        XCTAssertEqual(shown.caption, "AR-48 · S/N A1452")
        XCTAssertEqual(shown.stackedCaption, "AR-48\nS/N A1452")
        XCTAssertEqual(shown.spoken, "Aurora Comfort AR-48. Serial number A1452")
        let marked = visitUnit(unit.adding(["model_text": "A · B", "serial": "12 · 34"]))
        XCTAssertEqual(marked.stackedCaption, "A · B\nS/N 12 · 34")
        for asset: Record in [[:], ["serial": "09"], ["model_text": "C42"], unit.adding(["serial": " "])] {
            let identity = visitUnit(asset)
            XCTAssertEqual(identity.stackedCaption, identity.caption)
        }
    }

    func testEquipmentTitleNeedsOnlyTheSerial() {
        for site in [" ", " Aurora Comfort AR-48TC "] {
            let asset = unit.adding(["site_name": site])
            let identity = visitUnit(asset)
            XCTAssertEqual(identity.title, "Aurora Comfort AR-48TC")
            XCTAssertEqual(identity.caption, "S/N AC2291047")
            XCTAssertEqual(identity.spoken, "Serial number AC2291047")
            XCTAssertEqual(visitUnit(asset.adding(["serial": " "])).caption, "")
        }
        XCTAssertEqual(visitUnit(unit.adding(["site_name": "AR-48TC"])).caption, "S/N AC2291047")
    }

    func testLongModelStillFitsWhenTheSerialIsMissing() {
        let model = String(repeating: "M", count: 60)
        let identity = visitUnit(unit.adding(["model_text": model, "serial": ""]))
        XCTAssertEqual(identity.caption, String(repeating: "M", count: 31) + "…")
        XCTAssertEqual(identity.spoken, "Aurora Comfort " + model)
    }

    func testMissingFieldsLeaveNoStraySeparatorsOrSerialLabels() {
        let identity = visitUnit(unit.adding(["serial": " \n"]))
        XCTAssertEqual(identity.caption, "Aurora Comfort AR-48TC")
        XCTAssertEqual(identity.spoken, identity.caption)
        XCTAssertEqual(visitUnit(["serial": "09"]).caption, "S/N 09")
        let missing = visitUnit([:])
        XCTAssertEqual(missing.title, "Unit to identify")
        XCTAssertEqual(missing.caption, "")
        XCTAssertEqual(missing.spoken, "")
    }

    func testOnlyShortensPastTheUnicodeLimitsAndKeepsTheFullSpokenValues() {
        let model = "ABCDEFGHIJ🔧X"
        let serial = "12🔧01234567890"
        let exact = unit.adding(["model_text": model, "serial": serial])
        XCTAssertEqual(visitUnit(exact).caption, "\(model) · S/N \(serial)")
        let long = visitUnit(unit.adding(["model_text": model + "Y", "serial": "0" + serial]))
        XCTAssertEqual(long.caption, "ABCDEFGHIJ🔧… · S/N …🔧01234567890")
        XCTAssertEqual(long.stackedCaption, "ABCDEFGHIJ🔧…\nS/N …🔧01234567890")
        XCTAssertEqual(long.spoken, "Aurora Comfort \(model)Y. Serial number 0\(serial)")
        XCTAssertEqual(long.equipment, "Aurora Comfort \(model)Y")
        XCTAssertEqual(long.serial, "0" + serial)
    }
}
