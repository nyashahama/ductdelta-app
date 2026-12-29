import XCTest

@testable import FieldKit

final class SiteAddressTests: XCTestCase {
    func testOnlyTheTrimmedAddressIsSentInASingleSearch() throws {
        let raw = "12 A+B & West #4\nSão Paulo?x=3"
        let address = try XCTUnwrap(SiteAddress(" \n" + raw + "  "))
        XCTAssertEqual(address.text, raw)
        XCTAssertEqual(
            address.maps.absoluteString,
            "https://maps.apple.com/?q=12%20A%2BB%20%26%20West%20%234%0AS%C3%A3o%20Paulo%3Fx%3D3")
        XCTAssertNil(SiteAddress(" \n\t "))
        XCTAssertNil(SiteAddress("12\u{0} Main St"))
    }
}
