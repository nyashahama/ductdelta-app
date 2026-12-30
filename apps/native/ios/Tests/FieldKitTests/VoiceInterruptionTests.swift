import XCTest

@testable import FieldKit

final class VoiceInterruptionTests: XCTestCase {
    func testInterruptionStopsAnActiveRecorderAndCancelStaysQuiet() {
        let gate = VoiceGate()
        for held in [false, true] {
            let id = gate.begin(held: held)
            XCTAssertEqual(gate.finish(id, reason: .interrupt, recording: true), .interrupted)
            XCTAssertFalse(gate.held)
            XCTAssertEqual(gate.finish(id, reason: .release), .discard)
            for recording in [false, true] {
                let retry = gate.begin(held: held)
                XCTAssertEqual(gate.finish(retry, reason: .cancel, recording: recording), .discard)
            }
        }
    }

    func testInterruptedRecorderCannotSubmitOrOfferReview() {
        let gate = VoiceGate()
        for reason: TakeEnd in [.release, .send, .limit] {
            let id = gate.begin(held: reason == .release)
            XCTAssertEqual(gate.finish(id, reason: reason, recording: false), .interrupted)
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
        XCTAssertEqual(gate.finish(old, reason: .interrupt), .discard)
        XCTAssertEqual(gate.finish(old, reason: .limit, recording: false), .discard)
        XCTAssertTrue(gate.canStart(next, active: true))
        XCTAssertEqual(gate.finish(next, reason: .release, recording: true), .submit)
    }
}
