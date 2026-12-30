import XCTest

@testable import FieldKit

final class VoiceInterruptionTests: XCTestCase {
    func testLateTicksDoNotMoveReviewPastTheRecorderCutoff() throws {
        let start = ContinuousClock.now
        let clock = VoiceTimer(start: start)
        var tick = clock.tick(at: start)
        // Just 25 ms extra per relative sleep would total 60.475 seconds.
        for second in 1...59 {
            let next = try XCTUnwrap(tick.next)
            XCTAssertEqual(next, start + .seconds(second))
            tick = clock.tick(at: next + .milliseconds(25))
            XCTAssertEqual(tick.elapsed, second)
        }
        XCTAssertNil(tick.next)
    }

    func testTimerSkipsMissedRedrawsAndStopsAtTheLimit() {
        let start = ContinuousClock.now
        let clock = VoiceTimer(start: start)
        let late = clock.tick(at: start + .milliseconds(58_860))
        XCTAssertEqual(late.elapsed, 58)
        XCTAssertEqual(late.next, start + .seconds(59))
        for seconds in [59, 60, 63] {
            let tick = clock.tick(at: start + .seconds(seconds))
            XCTAssertEqual(tick.elapsed, 59)
            XCTAssertNil(tick.next)
        }
    }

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
