import XCTest

@testable import FieldKit

final class DialStepTests: XCTestCase {
    private var specs: [String: UnitSpec] = [:]

    override func setUpWithError() throws {
        let path = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../shared/units.json")
        specs = try JSONDecoder().decode([String: UnitSpec].self, from: Data(contentsOf: path))
    }

    private func step(_ text: String, _ direction: Int, _ unit: String) -> String? {
        adjustReading(text, direction, unit, specs[unit]!)
    }

    func testMeterVerdictRequiresBothAValueAndATolerance() {
        let target: Record = ["value": 10, "unit": "degC"]
        let range = target.adding(["tolerance": 2])
        XCTAssertEqual(meterScale(target, "degC", 10)?.verdict, .reference)
        XCTAssertEqual(meterScale(range, "degC", nil)?.verdict, .reference)
        XCTAssertEqual(meterScale(range, "degC", 12)?.verdict, .within)
        XCTAssertEqual(meterScale(range, "degC", 7)?.verdict, .outside)
        XCTAssertEqual(meterScale(range, "degC", 14)?.verdict, .outside)
    }

    func testResistanceToleranceIncludesTheEndsWithoutWideningTheBand() throws {
        func verdict(_ target: Double, _ tolerance: Double, _ input: String) throws -> MeterVerdict {
            let expected: Record = ["value": target, "unit": "ohm", "tolerance": tolerance]
            let reading = try XCTUnwrap(specs["ohm"]?.parse(input))
            return try XCTUnwrap(meterScale(expected, "ohm", reading)?.verdict)
        }
        XCTAssertEqual(try verdict(9_000_000.01, 0.12, "9000000.13"), .within)
        XCTAssertEqual(try verdict(9_000_000.01, 0.12, "9000000.13000001"), .outside)
        XCTAssertEqual(try verdict(9_000_000.05, 0.01, "9000000,04"), .within)
        XCTAssertEqual(try verdict(1e12, 0.01, "999999999999.99"), .within)
        XCTAssertEqual(try verdict(1e12, 0.119999, "999999999999.88"), .outside)
        XCTAssertEqual(try verdict(0.1, 0.000999999, "0.101"), .within)
        XCTAssertEqual(try verdict(0.1, 0.000999998, "0.101"), .outside)
    }

    func testReadoutShowsTheCorrectionForTheDigitsOnScreen() throws {
        let spec = try XCTUnwrap(specs["degF"])
        func issue(_ raw: String) -> MeterCorrection? {
            spec.meterCorrection(raw, spec.parse(raw))
        }
        XCTAssertNil(issue(""))
        XCTAssertNil(issue("-"))
        XCTAssertNil(issue("-12.3456789012345"))
        XCTAssertNil(issue("54,1"))
        let extra = try XCTUnwrap(issue("-12.34567890123456"))
        XCTAssertEqual(extra.hint, "Delete extra digit")
        XCTAssertEqual(extra.explanation, "Use at most 15 digits. Delete the extra digit before saving.")
        XCTAssertEqual(issue("9000000000000000"), extra)
        let rejected = try XCTUnwrap(issue("99999"))
        XCTAssertEqual(rejected.hint, "Check value and unit")
        XCTAssertEqual(rejected.explanation, "Entry limits are -459.67 to 2500 °F.")
        XCTAssertEqual(issue("-459,68"), rejected)
        XCTAssertNil(issue("-459,67"))
        XCTAssertNil(issue("2500"))
        XCTAssertEqual(issue("1.2.3")?.explanation, "Use digits and at most one decimal point or comma.")
        XCTAssertEqual(issue("1.2.3"), issue("1e4"))
        XCTAssertNil(issue("401"))  // Unusual but allowed with confirmation.
    }

    func testRepairCheckUsesEntryLimitsForTheSelectedUnit() throws {
        func warning(_ unit: String, _ raw: String) throws -> String? {
            let spec = try XCTUnwrap(specs[unit])
            let evidence = RepairEvidence(card: [:], unit: unit, spec: spec, before: 1)
            return RepairValidation(["after": raw], [:], evidence, edit: false)
                .warnings.first { $0.field == "after" }?.message
        }
        XCTAssertEqual(try warning("degC", "5444"), "Entry limits are -273.15 to 1370 °C.")
        XCTAssertEqual(try warning("psig", "-14,71"), "Entry limits are -14.7 to 3000 psig.")
        XCTAssertEqual(try warning("ohm", "-1"), "Entry limits are 0 to 1000000000000 Ω.")
        XCTAssertEqual(try warning("uF", "1234567890123456"), ReadingStrings.digitLimit)
        XCTAssertEqual(try warning("degF", "401"), ReportStrings.confirmUnusual)
        XCTAssertNil(try warning("degF", "54"))
    }

    func testSmallMeterDifferencesKeepTheirDirectionAndTheOriginalDecision() throws {
        let expected: Record = ["value": 1, "unit": "inWC", "tolerance": 0]
        let above = try XCTUnwrap(meterScale(expected, "Pa", 249.088911))
        let below = try XCTUnwrap(meterScale(expected, "Pa", 249.088909))
        XCTAssertEqual(above.comparison("Pa"), "Less than 0.001 Pa above range")
        XCTAssertEqual(below.comparison("Pa"), "Less than 0.001 Pa below range")
        XCTAssertEqual(meterScale(expected, "Pa", 249.0889101)?.comparison("Pa"), "Within range")
        XCTAssertEqual(meterScale(expected, "inWC", 1.001)?.comparison("in. WC"), "0.001 in. WC above range")
    }

    func testMeterLabelsRoundDecimalTiesAndKeepNarrowTolerances() {
        XCTAssertEqual(formatReading(0.5005), "0.501")
        XCTAssertEqual(formatReading(-0.5005), "-0.501")
        XCTAssertEqual(formatReading(0.00001), "0.00001")
        let fine: Record = ["value": 1e12, "unit": "ohm", "tolerance": 0.00001]
        XCTAssertEqual(meterScale(fine, "ohm", nil)?.expected("Ω"), "1000000000000 ± 0.00001 Ω")
        let temperature: Record = ["value": 68, "unit": "degF", "tolerance": 0.00018]
        XCTAssertEqual(meterScale(temperature, "degC", nil)?.expected("°C"), "20 ± 0.0001 °C")
    }

    func testStepsInTheSelectedMeterUnitWithoutRounding() {
        XCTAssertEqual(step("165", -1, "Pa"), "160")
        XCTAssertEqual(step("165", 1, "Pa"), "170")
        XCTAssertEqual(step("165.20", 1, "Pa"), "170.20")
        XCTAssertEqual(step("1", 1, "inWC"), "1.01")
        XCTAssertEqual(step("10.00", 1, "inWC"), "10.01")
        XCTAssertEqual(step("0.12345", 1, "inWC"), "0.13345")
        XCTAssertEqual(step("-0.01", 1, "inWC"), "0.00")
        XCTAssertEqual(step("0.0", -1, "VDC"), "-1.0")
        XCTAssertEqual(step("0.000000000001", 1, "VAC"), "1.000000000001")
        XCTAssertEqual(step("24,50", 1, "VAC"), "25.50")
        XCTAssertEqual(step("999999999999.00", 1, "ohm"), "1000000000000.00")
    }

    func testStopsOnlyTheDirectionThatWouldCrossTheLimit() {
        for (unit, spec) in specs {
            let low = formatReading(spec.hard[0])
            let high = formatReading(spec.hard[1])
            XCTAssertNil(step(low, -1, unit), unit)
            XCTAssertNotNil(step(low, 1, unit), unit)
            XCTAssertNil(step(high, 1, unit), unit)
            XCTAssertNotNil(step(high, -1, unit), unit)
        }
        XCTAssertEqual(step("660", 1, "VAC"), "661")
        XCTAssertEqual(step("14999", 1, "VAC"), "15000")
        XCTAssertEqual(step("15000", -1, "VAC"), "14999")
        XCTAssertNil(step("0.000001", -1, "VAC"))
        XCTAssertNil(step("249999", 1, "Pa"))
    }

    func testDoesNotRepairInvalidInputOrDiscardPrecisionToFit() {
        for text in ["", "-", "1e2", "1.2.3", "15001", "0.123456789012345"] {
            XCTAssertNil(step(text, -1, "VAC"), text)
        }
        XCTAssertNil(step("9.12345678901234", 1, "VAC"))
        XCTAssertEqual(step("9.12345678901234", -1, "VAC"), "8.12345678901234")
    }
}
