import XCTest

@testable import FieldKit

@MainActor func waitForPoll(
    file: StaticString = #filePath, line: UInt = #line, _ ready: () -> Bool
) async throws {
    for _ in 0..<300 {
        if ready() { return }
        try await Task.sleep(for: .milliseconds(10))
    }
    XCTFail("The expected state did not appear during the connection check", file: file, line: line)
}

final class AccountPollTests: XCTestCase {
    @MainActor private func offline(_ api: ServiceStub) async throws -> FieldModel {
        let work = try api.restore()
        _ = try? await work.request("/me")
        XCTAssertTrue(work.offline)
        let model = FieldModel(workspace: work, specs: [:])
        model.signedIn = true
        return model
    }

    @MainActor func testOlderAccountReadCannotUndoANewerCheck() async throws {
        for fails in [false, true] {
            let api = ServiceStub()
            let work = try api.restore()
            let old = work.profile
            api.request = { _, _ in
                api.request = { _, _ in old.adding(["tenant": ["id": "team", "name": "Newer"]]) }
                try await work.refreshAccount()
                if fails { throw URLError(.networkConnectionLost) }
                return old
            }
            _ = try? await work.refreshAccount()
            XCTAssertEqual(work.profile.obj("tenant").str("name"), "Newer")
            XCTAssertFalse(work.offline)
        }
    }

    @MainActor func testOfflinePollKeepsActionsAndFeedbackAvailable() async throws {
        let api = ServiceStub()
        let model = try await offline(api)
        model.notice = "Saved on this phone"
        model.error = "Review the reading"
        var reads = [String]()
        var entered = false
        var release = false
        var returned = false
        api.request = { path, _ in
            reads.append(path)
            entered = true
            try await waitForPoll { release }
            returned = true
            throw URLError(.notConnectedToInternet)
        }
        model.tick(45)
        try await waitForPoll { entered }
        XCTAssertFalse(model.busy)
        XCTAssertEqual(model.notice, "Saved on this phone")
        XCTAssertEqual(model.error, "Review the reading")
        model.tick(90)
        model.go(.account)
        try await waitForPoll { model.route == Route(.account) }
        XCTAssertEqual(model.route, Route(.account))
        release = true
        try await waitForPoll { returned && !model.busy }
        XCTAssertTrue(model.workspace.offline)
        XCTAssertEqual(model.route, Route(.account))
        XCTAssertEqual(reads, ["/me"])
    }

    @MainActor func testPollRespectsRevocationEvenAfterTheTechnicianMoves() async throws {
        let api = ServiceStub()
        let model = try await offline(api)
        api.request = { path, _ in
            XCTAssertEqual(path, "/me")
            model.go(.account)
            await Task.yield()
            throw ServiceError("Signed out", status: 401)
        }
        model.tick(45)
        try await waitForPoll { !model.signedIn }
        XCTAssertFalse(model.workspace.signedIn)
        XCTAssertEqual(model.route, Route(.day))
    }

    @MainActor func testARequiredUpdateStillWinsDuringAConnectionCheck() async throws {
        let api = ServiceStub()
        let model = try await offline(api)
        api.request = { _, _ in throw ServiceError("Update needed", status: 426) }
        model.tick(45)
        try await waitForPoll { model.workspace.updateRequired }
        XCTAssertTrue(model.signedIn)
        XCTAssertFalse(model.busy)
    }

    @MainActor func testReconnectDoesNotReloadAnEditedFormOrSendAnUnrelatedDraft() async throws {
        let api = ServiceStub()
        let model = try await offline(api)
        try await model.open(Route(.new))
        var reads = [String]()
        api.request = { path, _ in
            reads.append(path)
            model.set("issue", "Saved words")
            return model.workspace.profile
        }
        let generation = model.dayGeneration
        model.tick(45)
        try await waitForPoll { !model.workspace.offline && !model.busy }
        XCTAssertEqual(model.dayGeneration, generation)
        XCTAssertEqual(model.field("issue"), "Saved words")
        XCTAssertEqual(reads, ["/me"])
        XCTAssertTrue(model.workspace.queue.isEmpty)
    }

    @MainActor func testReconnectRefreshesAnUnchangedDay() async throws {
        let api = ServiceStub()
        let model = try await offline(api)
        var reads = [String]()
        api.request = { path, _ in
            reads.append(path)
            if path == "/me" { return model.workspace.profile }
            return ["items": [Record]()]
        }
        model.tick(45)
        try await waitForPoll { reads.count > 1 && !model.busy }
        XCTAssertFalse(model.workspace.offline)
        XCTAssertEqual(reads, ["/me", dayPath])
    }

    @MainActor func testAClockTickCannotResumeABackgroundPhone() async throws {
        let api = ServiceStub()
        let model = try await offline(api)
        model.pause()
        api.request = { _, _ in
            XCTFail("A suspended phone must wait for resume")
            throw URLError(.notConnectedToInternet)
        }
        model.tick(45)
        XCTAssertFalse(model.busy)
        for _ in 0..<10 { await Task.yield() }
    }
}
