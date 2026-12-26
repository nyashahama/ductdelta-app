import XCTest

@testable import FieldKit

final class ProfileBadgeTests: XCTestCase {
    func testFirstAndLastNamesOnly() {
        XCTAssertEqual(technicianInitials("  Alex   Sam Rivera "), "AR")
        XCTAssertEqual(technicianInitials("wen\u{a0}wang"), "WW")
        XCTAssertEqual(technicianInitials("李"), "李")
        XCTAssertEqual(technicianInitials(" \t\n\u{a0}"), "")
        XCTAssertEqual(technicianInitials(""), "")
    }

    func testOneGraphemePerNameAfterUppercasing() {
        XCTAssertEqual(technicianInitials("éloïse d’Arcy"), "ÉD")
        XCTAssertEqual(technicianInitials("a\u{301}ngel Gómez"), "ÁG")
        XCTAssertEqual(technicianInitials("ßilva West"), "SW")
        XCTAssertEqual(technicianInitials("x\u{301}a 𐐨da"), "X\u{301}𐐀")
        XCTAssertEqual(technicianInitials("👩🏾‍🔧 Lee"), "👩🏾‍🔧L")
    }
}
