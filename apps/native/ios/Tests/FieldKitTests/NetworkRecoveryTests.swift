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

    @MainActor func testReconnectDuringAJobReadKeepsTheSavedLabelUntilTheNextLiveJob() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let epoch = work.epoch
        var network = NetworkRecovery(epoch: epoch)
        let route = Route(.job, "j")
        let profile = work.profile
        var reads = 0
        api.request = { path, _ in
            if path == "/me" { return profile }
            XCTAssertEqual(path, "/jobs/j")
            reads += 1
            if reads == 2 {
                // Signal comes back before the first interrupted refresh returns.
                network.observe(online: false)
                network.observe(online: true)
                XCTAssertFalse(network.take(epoch: epoch, busy: true, retryIn: 0))
                throw URLError(.networkConnectionLost)
            }
            return ["id": "j", "assigned_to": "tech", "status": "open", "version": reads]
        }
        let initial = try await work.get(route.path)
        network.observe(online: false)
        XCTAssertFalse(work.savedDetail(route, route.markSaved(initial)).isEmpty)
        network.observe(online: true)
        XCTAssertTrue(network.take(epoch: work.epoch, busy: false, retryIn: work.retryIn()))
        let saved = try await work.get(route.path)
        XCTAssertEqual(saved.int("version"), 1)
        try await work.refreshAccount()
        XCTAssertFalse(work.offline)
        XCTAssertFalse(work.savedDetail(route, saved).isEmpty)
        XCTAssertTrue(network.take(epoch: work.epoch, busy: false, retryIn: work.retryIn()))
        let fresh = try await work.get(route.path)
        XCTAssertEqual(fresh.int("version"), 3)
        XCTAssertTrue(work.savedDetail(route, fresh).isEmpty)
        XCTAssertFalse(network.take(epoch: work.epoch, busy: false, retryIn: work.retryIn()))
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
