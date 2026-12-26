import XCTest

@testable import FieldKit

final class VoicePurposeTests: XCTestCase {
    func testEachPurposeExplainsTheEffectBeforeReleaseAndAfterTheLimit() {
        let choices: [(VoicePurpose, String, String)] = [
            (.symptom, "transcribe", "Transcribe recording"),
            (.answer, "send", "Send recording"),
            (.note, "save", "Save voice note"),
        ]
        for (purpose, verb, commit) in choices {
            XCTAssertEqual(purpose.commit, commit)
            XCTAssertEqual(purpose.recording(held: true), "Release to " + verb)
            XCTAssertEqual(purpose.recording(held: false), "Stop and " + verb)
            XCTAssertTrue(purpose.hint.contains("release to " + verb))
            XCTAssertTrue(purpose.hint.contains("slide away to cancel"))
            XCTAssertTrue(purpose.hint.contains("hands-free"))
            XCTAssertFalse(purpose.name.isEmpty)
        }
    }
}
