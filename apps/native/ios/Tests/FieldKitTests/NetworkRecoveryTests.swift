import XCTest

@testable import FieldKit

final class NetworkRecoveryTests: XCTestCase {
    func testBindAndHealthyNetworkChangesDoNotRefresh() {
        var path = NetworkRecovery(epoch: 1)
        path.observe(online: true)
        path.observe(online: true)
        XCTAssertFalse(path.take(epoch: 1, busy: false, retryIn: 0))
        path.observe(online: false)
        XCTAssertFalse(path.take(epoch: 1, busy: false, retryIn: 0))
        path.observe(online: true)
        XCTAssertTrue(path.take(epoch: 1, busy: false, retryIn: 0))
        path.observe(online: true)
        XCTAssertFalse(path.take(epoch: 1, busy: false, retryIn: 0))
    }

    func testOfflineStartAndBusyRecoveryWaitForTheLatestPath() {
        var path = NetworkRecovery(epoch: 1)
        path.observe(online: false)
        path.observe(online: true)
        XCTAssertFalse(path.take(epoch: 1, busy: true, retryIn: 0))
        path.observe(online: false)
        XCTAssertFalse(path.take(epoch: 1, busy: false, retryIn: 0))
        path.observe(online: true)
        XCTAssertFalse(path.take(epoch: 1, busy: true, retryIn: 0))
        path.observe(online: true)
        XCTAssertTrue(path.take(epoch: 1, busy: false, retryIn: 0))
        XCTAssertFalse(path.take(epoch: 1, busy: false, retryIn: 0))
    }

    func testPauseSignOutAndServerWaitDiscardDeferredRecovery() {
        for (epoch, wait) in [(nil as Int?, 0), (2, 0), (1, 9)] {
            var path = NetworkRecovery(epoch: 1)
            path.observe(online: false)
            path.observe(online: true)
            XCTAssertFalse(path.take(epoch: epoch, busy: true, retryIn: wait))
            XCTAssertFalse(path.take(epoch: 1, busy: false, retryIn: 0))
        }
    }
}
