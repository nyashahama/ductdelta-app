import XCTest

@testable import FieldKit

final class VoiceInterruptionTests: XCTestCase {
    func testInterruptedRecorderCannotSubmitOrOfferReview() {
        let gate = VoiceGate()
        for reason: TakeEnd in [.release, .send, .limit] {
            let id = gate.begin(held: reason == .release)
            XCTAssertEqual(gate.finish(id, reason: reason, recording: false), .discard)
            XCTAssertFalse(gate.canStart(id, active: true))
            XCTAssertFalse(gate.held)
            XCTAssertEqual(gate.finish(id, reason: .send, recording: true), .discard)
        }
    }

    func testLateInterruptionLeavesReplacementTakeAlone() {
        let gate = VoiceGate()
        let old = gate.begin(held: false)
        XCTAssertEqual(gate.finish(old, reason: .cancel), .discard)
        let next = gate.begin(held: true)
        XCTAssertEqual(gate.finish(old, reason: .limit, recording: false), .discard)
        XCTAssertTrue(gate.canStart(next, active: true))
        XCTAssertEqual(gate.finish(next, reason: .release, recording: true), .submit)
    }
}
