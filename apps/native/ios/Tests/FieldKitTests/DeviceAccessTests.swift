import XCTest

@testable import FieldKit

final class DeviceAccessTests: XCTestCase {
    private let mine: Record = [
        "id": "0199d809-a273-7d9d-84f7-110e64672982", "current": true, "kind": "bearer",
        "created_at": "2026-01-01T12:02:00Z", "last_seen_at": "2026-01-01T12:02:00Z", "user_agent": "Android 15",
    ]
    private let target: Record = [
        "id": "0199d809-a273-7d9d-84f7-110e64672983", "current": false, "kind": "bearer",
        "created_at": "2026-01-01T12:01:09Z", "last_seen_at": "2026-01-01T12:02:01Z",
        "user_agent": "CFNetwork Darwin",
    ]
    private var list: Record { ["items": [target, mine]] }

    func testTheCurrentPhoneAndSimilarSessionsCanBeToldApart() throws {
        let twin = target.adding(["id": uuid7()])
        let web = target.adding([
            "id": uuid7(), "kind": "cookie", "user_agent": "Linux Android Chrome/1 Safari/2 EdgA/3",
        ])
        let rows = try XCTUnwrap(deviceRows(["items": [web, twin, mine, target]]))
        XCTAssertEqual(rows.first?.id, mine.id)
        XCTAssertEqual(rows.first?.name, "Android phone")
        XCTAssertEqual(rows.first(where: { $0.id == web.id })?.name, "Edge on Android")
        let phones = rows.filter { $0.name == "iPhone" }
        XCTAssertEqual(phones.count, 2)
        XCTAssertEqual(Set(phones.map(\.distinction)), ["1 of 2", "2 of 2"])
        XCTAssertEqual(phones.first?.signedIn, target.str("created_at"))
        for wrong in [
            [target], [mine, mine], [mine, target, target], [mine, target.adding(["id": "../other"])],
            [mine, target.adding(["current": 0])], [mine, target.adding(["kind": "admin"])],
            [mine, target.adding(["created_at": "yesterday"])], [mine, target.adding(["current": true])],
        ] {
            XCTAssertNil(deviceRows(["items": wrong]))
        }
    }

    @MainActor func testNeverRevokeThisDeviceOrAChangedSelection() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        XCTAssertNil(work.deviceReview(list, mine.id))
        let review = try XCTUnwrap(work.deviceReview(list, target.id))
        api.request = { _, _ in
            XCTFail("No remote action on a stale selection")
            return [:]
        }
        let updated = target.adding(["created_at": "2026-02-01T12:01:09Z"])
        for response: Record in [[:], ["items": [mine]], ["items": [mine, updated]]] {
            do {
                _ = try await work.revokeDevice(review, response)
                XCTFail()
            } catch {}
        }
        let other = try api.restore("different")
        do {
            _ = try await other.revokeDevice(review, list)
            XCTFail()
        } catch {}
    }

    @MainActor func testOnlyFreshAbsenceConfirmsARemoteSignOut() async throws {
        for code in [0, 204, 404, 429, 503] {
            let api = ServiceStub()
            let work = try api.restore()
            let review = try XCTUnwrap(work.deviceReview(list, target.id))
            var methods = [String]()
            api.inspect = { method, _, _ in methods.append(method) }
            api.request = { [mine, target] path, _ in
                if path == "/auth/sessions" { return ["items": [mine]] }
                XCTAssertEqual(path, "/auth/sessions/" + target.id)
                if code == 0 { throw URLError(.networkConnectionLost) }
                if code == 204 { return [:] }
                throw ServiceError("Not confirmed", status: code, retryAfter: code == 429 ? 1 : 0)
            }
            if [0, 204, 404].contains(code) {
                let fresh = try await work.revokeDevice(review, list)
                XCTAssertEqual(fresh.rows("items").map(\.id), [mine.id])
                XCTAssertEqual(methods, ["DELETE", "GET"])
            } else {
                do {
                    _ = try await work.revokeDevice(review, list)
                    XCTFail()
                } catch let issue as ServiceError { XCTAssertEqual(issue.status, code) }
                XCTAssertEqual(methods, ["DELETE"])
            }
        }
        for response: Record in [list, [:], ["items": []], ["items": [mine.adding(["id": uuid7()])]]] {
            let api = ServiceStub()
            let work = try api.restore()
            let review = try XCTUnwrap(work.deviceReview(list, target.id))
            api.request = { path, _ in
                if path == "/auth/sessions" { return response }
                throw URLError(.networkConnectionLost)
            }
            do {
                _ = try await work.revokeDevice(review, list)
                XCTFail("Unconfirmed sign-out")
            } catch {}
        }
    }

    @MainActor func testForegroundRechecksAnElapsedWaitWhileRefreshing() async throws {
        let model = FieldModel(workspace: try ServiceStub().restore(), specs: [:])
        model.signedIn = true
        model.devices.review = try XCTUnwrap(model.workspace.deviceReview(list, target.id))
        let original = model.devices.review
        model.devices.pause(5, now: Date().addingTimeInterval(-7))
        model.busy = true
        model.pause()
        XCTAssertEqual(model.devices.wait, 5)
        model.resume()
        XCTAssertEqual(model.devices.wait, 0)
        XCTAssertEqual(model.devices.review, original)
    }

    @MainActor func testCancelDuringWaitAndOfflineRefreshDoNotRemoveAnyDevice() async throws {
        let api = ServiceStub()
        let model = FieldModel(workspace: try api.restore(), specs: [:])
        var deletes = 0
        api.request = { [self] path, _ in
            if path == "/auth/sessions" { return list }
            deletes += 1
            throw ServiceError("Wait", status: 429, retryAfter: 60)
        }
        model.signedIn = true
        try await model.open(Route(.devices))
        model.selectDevice(target.id)
        let review = try XCTUnwrap(model.devices.review)
        model.signOutDevice(review)
        while model.busy { await Task.yield() }
        XCTAssertEqual(deletes, 1)
        XCTAssertGreaterThan(model.devices.wait, 0)
        model.signOutDevice(review)
        while model.busy { await Task.yield() }
        XCTAssertEqual(deletes, 1)
        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        do {
            try await model.load()
            XCTFail()
        } catch {}
        XCTAssertEqual(model.devices.review, review)
        XCTAssertEqual(model.devices.review?.target.signedIn, target.str("created_at"))
        model.back()
        XCTAssertNil(model.devices.review)
        XCTAssertEqual(model.route.page, .devices)
        XCTAssertGreaterThan(model.devices.wait, 0)
        model.devices.tick(now: Date().addingTimeInterval(62))
        XCTAssertEqual(model.devices.wait, 0)
        model.signOutDevice(review)
        XCTAssertFalse(model.busy)
        XCTAssertEqual(deletes, 1)
    }
}
