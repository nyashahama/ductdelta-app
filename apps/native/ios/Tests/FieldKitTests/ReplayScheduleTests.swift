import XCTest

@testable import FieldKit

final class ReplayScheduleTests: XCTestCase {
    func testIdleBackoffCapAndSuccessfulBatch() {
        var schedule = ReplaySchedule()
        var now = 1_000
        XCTAssertFalse(schedule.isDue(nowMs: now))
        XCTAssertTrue(schedule.mayStart(nowMs: now))
        for seconds in [1, 2, 4, 8, 16, 32, 60, 60] {
            schedule.recordFailure(nowMs: now, jitter: 0)
            now += seconds * 1_000
            XCTAssertFalse(schedule.isDue(nowMs: now - 1))
            XCTAssertTrue(schedule.isDue(nowMs: now))
        }
        schedule.reset()
        XCTAssertFalse(schedule.isDue(nowMs: now))
        schedule.recordFailure(nowMs: now, jitter: 0)
        XCTAssertTrue(schedule.isDue(nowMs: now + 1_000))
    }

    func testEnqueueWaitsForLocalBackoffButManualRetryCanInterruptIt() {
        var schedule = ReplaySchedule()
        schedule.recordFailure(nowMs: 0, jitter: -200)
        XCTAssertEqual(schedule.retryIn(nowMs: 0), 0)
        XCTAssertFalse(schedule.mayStart(nowMs: 799))
        XCTAssertTrue(schedule.mayStart(nowMs: 799, interrupt: true))
        XCTAssertTrue(schedule.isDue(nowMs: 800))
        schedule.recordFailure(nowMs: 800, jitter: 200)
        XCTAssertFalse(schedule.isDue(nowMs: 3_199))
        XCTAssertTrue(schedule.isDue(nowMs: 3_200))
    }

    func testServerWaitSurvivesRestartWithoutRoundingDown() {
        var schedule = ReplaySchedule()
        schedule.recordFailure(nowMs: 1_999, retryAfter: 120, jitter: -200)
        let restored = ReplaySchedule(serverUntilMs: schedule.serverUntilMs)
        XCTAssertEqual(restored.retryIn(nowMs: 2_000), 120)
        XCTAssertEqual(restored.retryIn(nowMs: 121_998), 1)
        XCTAssertFalse(restored.mayStart(nowMs: 121_998, interrupt: true))
        XCTAssertTrue(restored.isDue(nowMs: 121_999))
        XCTAssertEqual(ReplaySchedule(legacyUntilSeconds: 122).retryIn(nowMs: 121_999), 1)
    }

    func testShortServerWaitCanExpireBeforeAutomaticRetry() {
        var schedule = ReplaySchedule()
        schedule.recordFailure(nowMs: 0, retryAfter: 1, jitter: 200)
        XCTAssertFalse(schedule.mayStart(nowMs: 999, interrupt: true))
        XCTAssertTrue(schedule.mayStart(nowMs: 1_000, interrupt: true))
        XCTAssertFalse(schedule.mayStart(nowMs: 1_000))
        XCTAssertTrue(schedule.isDue(nowMs: 1_200))
    }
}
