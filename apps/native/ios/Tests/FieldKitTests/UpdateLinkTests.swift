import XCTest

@testable import FieldKit

final class UpdateLinkTests: XCTestCase {
    func testOnlyTheConfiguredListingCanBeOfferedInARelease() {
        XCTAssertEqual(
            appStoreURL("1234567890", bundle: "com.ductdelta.mobile")?.absoluteString,
            "https://apps.apple.com/app/id1234567890")
        XCTAssertNil(appStoreURL("1234567890", bundle: "com.ductdelta.mobile.nativepreview"))
        XCTAssertNil(appStoreURL("1234567890", bundle: nil))
        for invalid in [
            "", "0", "01", " 123", "123 ", "１２３", "1?src=login", "123\n", "12345678901234567890",
            "https://example.test",
        ] {
            XCTAssertNil(appStoreURL(invalid, bundle: "com.ductdelta.mobile"), invalid)
        }
    }
}
