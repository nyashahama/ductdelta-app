import XCTest

@testable import FieldKit

private final class CleanupStorage: Storage {
    let base: TestStorage
    var failFirstMarker = false
    var markerWrites = 0
    var blockedFolder: String?

    init(_ base: TestStorage) { self.base = base }
    func read(_ key: String) -> Data? { base.read(key) }
    func write(_ key: String, _ data: Data?) throws {
        if key == "credentials", let data, let row = try JSONSerialization.jsonObject(with: data) as? Record,
            row["cleanup"] != nil
        {
            markerWrites += 1
            if failFirstMarker && markerWrites == 1 { throw CocoaError(.fileWriteUnknown) }
        }
        base.write(key, data)
    }
    func clear(_ scope: String) throws {
        if scope == blockedFolder { throw CocoaError(.fileWriteNoPermission) }
        base.clear(scope)
    }
}

// ServiceStub requires the existing bearer. Login requests must be anonymous.
private final class LoginTransport: Transport {
    let account: Record
    var logins = [String]()
    init(_ account: Record) { self.account = account }
    func send(_ path: String, method: String, token: String, body: Record?, key: String, version: Int) async throws
        -> Record
    {
        if path == "/auth/sign-out" { return [:] }
        XCTAssertEqual(token, "")
        logins.append(path)
        return path == "/auth/email/verify" ? account : [:]
    }
    func download(_ address: String, token: String) async throws -> Data {
        XCTFail()
        return Data()
    }
    func upload(_ data: Data, slot: Record) async throws { XCTFail() }
    func follow(_ id: String, after: Int, token: String, progress: @escaping @MainActor (String) -> Void)
        async throws
    { XCTFail() }
}

final class SessionFailureTests: XCTestCase {
    @MainActor func testSignOutRetriesCleanupMarker() async throws {
        let service = ServiceStub()
        let storage = CleanupStorage(service.storage)
        _ = try service.restore()
        let work = Workspace(origin: service.origin, api: service, storage: storage)
        try work.restore()
        try work.saveDraft("draft", fields: ["note": "Remove on sign-out"])
        storage.failFirstMarker = true
        _ = try? await work.signOut()
        XCTAssertFalse(work.signedIn)
        XCTAssertEqual(storage.markerWrites, 2)
        XCTAssertTrue(try storage.record("credentials").str("token").isEmpty)
        let restart = Workspace(origin: service.origin, api: service, storage: service.storage)
        try restart.restore()
        XCTAssertFalse(restart.signedIn)
        XCTAssertNil(service.storage.read("credentials"))
        XCTAssertTrue(try service.restore().drafts.isEmpty)
    }

    @MainActor func testFailedCleanupBlocksLoginUntilRetry() async throws {
        let service = ServiceStub()
        let storage = CleanupStorage(service.storage)
        let profile = try service.restore().profile
        let email = "tech@example.test"
        let api = LoginTransport(profile.adding(["user": profile.obj("user").adding(["email": email])]))
        let work = Workspace(origin: service.origin, api: api, storage: storage)
        try work.restore()
        try work.saveDraft("draft", fields: ["note": "Remove on sign-out"])
        let folder = try XCTUnwrap(profileScope(service.origin, profile))
        storage.blockedFolder = folder
        do {
            _ = try await work.signOut()
            XCTFail("Cleanup failed")
        } catch {}
        XCTAssertFalse(work.signedIn)
        for code in ["", "123456"] {
            do {
                try await work.authenticate(email, code: code)
                XCTFail("Cleanup still pending")
            } catch {}
        }
        XCTAssertTrue(api.logins.isEmpty)
        XCTAssertFalse(work.signedIn)
        XCTAssertEqual(try storage.record("credentials").str("cleanup"), folder)
        storage.blockedFolder = nil
        try work.restore()
        XCTAssertNil(storage.read("credentials"))
        try await work.authenticate(email, code: "123456")
        XCTAssertEqual(api.logins, ["/auth/email/verify"])
        XCTAssertTrue(work.signedIn)
        XCTAssertTrue(work.drafts.isEmpty)
    }

    @MainActor private func deniedStream(_ service: ServiceStub, status: Int) async throws -> Workspace {
        let work = try service.restore()
        let symptom: Record = ["kind": "symptom", "seq": 1, "id": "s", "payload": ["text": "Noise"]]
        let visit: Record = ["id": "v", "job_id": "job", "status": "active", "events": [symptom]]
        try work.store("/sessions/v", visit)
        XCTAssertEqual(try work.cached("/sessions/v").id, "v")
        try work.saveDraft("draft", fields: ["note": "Check panel"])
        var streams = 0
        var reads = 0
        var updates = 0
        service.stream = { id, cursor, _ in
            streams += 1
            XCTAssertEqual(id, "v")
            XCTAssertEqual(cursor, 1)
            throw ServiceError("Access denied", status: status)
        }
        service.request = { _, _ in
            reads += 1
            throw URLError(.notConnectedToInternet)
        }
        do {
            try await work.observeVisit("v", job: "job", initial: visit, progress: { _ in XCTFail() }) { _ in
                updates += 1
            }
        } catch let issue as ServiceError { XCTAssertEqual(issue.status, status) }
        XCTAssertEqual(streams, 1)
        XCTAssertEqual(reads, 0)
        XCTAssertEqual(updates, 1)
        return work
    }

    @MainActor func testStream401LocksAndKeepsDraft() async throws {
        let service = ServiceStub()
        let work = try await deniedStream(service, status: 401)
        XCTAssertFalse(work.signedIn)
        XCTAssertTrue(work.drafts.isEmpty)
        XCTAssertNil(service.storage.read("credentials"))
        let owner = try service.restore()
        XCTAssertEqual(owner.drafts.obj("draft").str("note"), "Check panel")
        XCTAssertTrue(try owner.cached("/sessions/v").isEmpty)
    }

    @MainActor func testStream426PersistsAcrossRestart() async throws {
        let service = ServiceStub()
        let work = try await deniedStream(service, status: 426)
        XCTAssertTrue(work.updateRequired)
        let restart = Workspace(origin: service.origin, api: service, storage: service.storage)
        try restart.restore()
        XCTAssertTrue(restart.updateRequired)
        XCTAssertEqual(restart.drafts.obj("draft").str("note"), "Check panel")
    }
}
