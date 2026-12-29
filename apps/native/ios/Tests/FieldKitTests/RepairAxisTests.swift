import XCTest

@testable import FieldKit

final class RepairAxisTests: XCTestCase {
    private func scale(_ target: Double, _ tolerance: Double?) -> MeterScale {
        MeterScale(target: target, tolerance: tolerance, reading: nil, outside: false)
    }

    func testZeroAndTheWholeExpectedRangeShareTheAxis() {
        for (target, delta) in [(-4.0, 1.0), (1, 5), (0, 2)] {
            let axis = RepairAxis(8, 2, scale(target, delta))
            XCTAssertGreaterThan(axis.origin, 0)
            XCTAssertLessThan(axis.position(target - delta), axis.origin)
            XCTAssertGreaterThanOrEqual(axis.position(target - delta), 0)
            XCTAssertLessThanOrEqual(axis.position(target + delta), 1)
            XCTAssertEqual(axis.position(0), axis.origin)
        }
    }

    func testBothReadingsUseTheSameReferenceWithoutImplyingAPass() throws {
        let axis = RepairAxis(72, 54, scale(55, 3))
        let expected = try XCTUnwrap(axis.reference)
        XCTAssertEqual(0, axis.origin)
        XCTAssertGreaterThan(axis.position(72), expected.upperBound)
        XCTAssertTrue(expected.contains(axis.position(54)))
        XCTAssertEqual(axis.position(54) / axis.position(72), 0.75, accuracy: 1e-8)
        let single = try XCTUnwrap(RepairAxis(-3, 1, scale(-2, nil)).reference)
        XCTAssertEqual(single.lowerBound, single.upperBound)
        XCTAssertNil(RepairAxis(7, nil, nil).reference)
        let zero = RepairAxis(0, 0, scale(0, 0))
        XCTAssertEqual(zero.position(0), 0)
        XCTAssertEqual(zero.reference, 0...0)
    }
}
