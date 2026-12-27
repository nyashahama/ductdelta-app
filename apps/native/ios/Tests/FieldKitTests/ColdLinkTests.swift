import XCTest

@testable import FieldKit

final class ColdLinkTests: XCTestCase {
    private let preview = "ductdelta-preview://profile/about"

    @MainActor private func coldModel(_ api: ServiceStub) throws -> FieldModel {
        // Seed only the stored login. The new process has no active epoch yet.
        let saved = try api.restore().profile
        api.request = { path, body in
            XCTAssertNil(body)
            if path == "/me" { return ["user": saved.obj("user"), "tenant": saved.obj("tenant")] }
            XCTAssertEqual(path, dayPath)
            return ["items": [Record]()]
        }
        let work = Workspace(origin: api.origin, api: api, storage: api.storage)
        return FieldModel(workspace: work, specs: [:])
    }

    @MainActor private func waitForIdle(_ model: FieldModel, file: StaticString = #filePath, line: UInt = #line)
        async
    {
        let deadline = ContinuousClock.now + .seconds(5)
        while model.busy && ContinuousClock.now < deadline { await Task.yield() }
        XCTAssertFalse(model.busy, file: file, line: line)
    }

    @MainActor func testOpeningProtectsTheTransitionUntilTheDayIsReady() async throws {
        let api = ServiceStub()
        let model = try coldModel(api)
        XCTAssertTrue(model.opening)
        let send = api.request
        var paths: [String] = []
        api.request = { path, body in
            await MainActor.run {
                paths.append(path)
                XCTAssertTrue(model.opening)
                XCTAssertFalse(model.signedIn)
                XCTAssertTrue(model.workspace.signedIn)
            }
            return try await send(path, body)
        }
        model.start()
        await waitForIdle(model)
        XCTAssertEqual(paths, ["/me", dayPath])
        XCTAssertFalse(model.opening)
        XCTAssertTrue(model.signedIn)
        api.request = send
    }

    @MainActor func testOpeningYieldsToSignInOrRecoveryAfterLocalChecks() async throws {
        let api = ServiceStub()
        let model = try coldModel(api)
        api.storage.records["credentials"] = Data("broken".utf8)
        model.start()
        await waitForIdle(model)
        XCTAssertTrue(model.locked)
        XCTAssertFalse(model.opening)
        XCTAssertFalse(model.signedIn)
        api.storage.records["credentials"] = nil
        model.start()
        await waitForIdle(model)
        XCTAssertFalse(model.locked)
        XCTAssertFalse(model.opening)
        XCTAssertFalse(model.signedIn)
    }

    @MainActor func testPreviewLinkBeforeStartOpensAfterRestoreAndBackReturnsToDay() async throws {
        let model = try coldModel(ServiceStub())
        model.receiveLink(preview, scheme: "ductdelta-preview")
        XCTAssertFalse(model.workspace.signedIn)
        XCTAssertFalse(model.busy)
        XCTAssertEqual(model.route, Route(.day))
        model.start()
        await waitForIdle(model)
        XCTAssertTrue(model.signedIn)
        XCTAssertEqual(model.route, Route(.account))
        XCTAssertTrue(model.error.isEmpty)
        XCTAssertTrue(model.notice.isEmpty)
        model.back()
        await waitForIdle(model)
        XCTAssertEqual(model.route, Route(.day))
        XCTAssertFalse(model.canBack)
    }

    @MainActor func testLinkDuringStartupWaitsForTheForeground() async throws {
        let model = try coldModel(ServiceStub())
        model.start()
        XCTAssertTrue(model.busy)
        model.receiveLink(preview, scheme: "ductdelta-preview")
        model.pause()
        await waitForIdle(model)
        XCTAssertTrue(model.signedIn)
        XCTAssertEqual(model.route, Route(.day))
        model.resume()
        await waitForIdle(model)
        XCTAssertEqual(model.route, Route(.account))
    }

    @MainActor func testWarmLinkSurvivesDayNavigationAndQueuedRefresh() async throws {
        let model = try coldModel(ServiceStub())
        model.start()
        await waitForIdle(model)
        try await model.open(Route(.profile))
        model.go(.day)
        XCTAssertTrue(model.busy)
        model.pause()
        model.receiveLink(preview, scheme: "ductdelta-preview")
        model.resume()
        await waitForIdle(model)
        XCTAssertEqual(model.route, Route(.account))
        model.back()
        await waitForIdle(model)
        XCTAssertEqual(model.route, Route(.day))
    }

    @MainActor func testPendingLinkCannotCrossALoginEvenForTheSameUser() async throws {
        let model = try coldModel(ServiceStub())
        model.start()
        await waitForIdle(model)
        model.pause()
        model.receiveLink(preview, scheme: "ductdelta-preview")
        let previous = model.workspace.epoch
        try model.workspace.restore()
        XCTAssertNotEqual(model.workspace.epoch, previous)
        model.resume()
        await waitForIdle(model)
        XCTAssertTrue(model.signedIn)
        XCTAssertEqual(model.route, Route(.day))
        model.receiveLink(preview, scheme: "ductdelta-preview")
        await waitForIdle(model)
        XCTAssertEqual(model.route, Route(.account))
    }

    @MainActor func testColdLinkRejectsExpiredOrWrongOriginCredentialsBeforeAnyRequest() async throws {
        for change in [["expires_at": "2000-01-01T00:00:00Z"], ["origin": "https://other.example.test"]] {
            let api = ServiceStub()
            let model = try coldModel(api)
            let saved = try api.storage.record("credentials")
            try api.storage.save("credentials", saved.adding(change))
            api.request = { _, _ in
                XCTFail("Invalid login used for a request")
                return [:]
            }
            model.receiveLink(preview, scheme: "ductdelta-preview")
            model.start()
            await waitForIdle(model)
            XCTAssertFalse(model.signedIn)
            XCTAssertFalse(model.canBack)
            XCTAssertEqual(model.route, Route(.day))
            XCTAssertEqual(model.notice, "Sign in, then open the link again.")
            XCTAssertNil(api.storage.read("credentials"))
        }
    }
}
