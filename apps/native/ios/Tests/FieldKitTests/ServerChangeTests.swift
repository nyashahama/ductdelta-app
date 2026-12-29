import XCTest

@testable import FieldKit

private final class ServerLogin: Transport {
    let account: Record
    var requests = [String]()
    init(_ profile: Record) {
        account = profile.adding([
            "token": "new", "user": profile.obj("user").adding(["email": "tech@example.test"]),
        ])
    }
    func send(_ path: String, method: String, token: String, body: Record?, key: String, version: Int) async throws
        -> Record
    {
        if path == "/auth/sign-out" {
            XCTAssertEqual(token, "new")
            return [:]
        }
        XCTAssertEqual(token, "")
        XCTAssertNil(body?["device_proof"])
        requests.append(path)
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

private final class BlockedCache: Storage {
    let base: TestStorage
    init(_ base: TestStorage) { self.base = base }
    func read(_ key: String) -> Data? { base.read(key) }
    func write(_ key: String, _ data: Data?) { base.write(key, data) }
    func clear(_ scope: String) throws { throw CocoaError(.fileWriteNoPermission) }
}

final class ServerChangeTests: XCTestCase {
    let other = "https://other.example.test"
    let email = "tech@example.test"

    @MainActor func testRecoveryIsAnonymousAndScopedToTheOriginalOwner() async throws {
        let service = ServiceStub()
        let original = try service.restore()
        let storage = service.storage
        let api = ServerLogin(original.profile)
        try storage.save("proof", ["origin": service.origin, "email": email, "device_proof": "original-proof"])
        try original.saveDraft("draft", fields: ["note": "Saved locally"])
        try original.store("/jobs/job", ["id": "job", "status": "open", "assigned_to": "tech", "version": 1])
        XCTAssertEqual(try original.cached("/jobs/job").id, "job")
        @MainActor func open(_ origin: String) throws -> Workspace {
            let phone = Workspace(origin: origin, api: api, storage: storage)
            try phone.restore()
            return phone
        }
        let changed = try open(other)
        XCTAssertTrue(changed.serverChanged)
        XCTAssertTrue(changed.profile.isEmpty && changed.drafts.isEmpty && changed.queue.isEmpty)
        XCTAssertNil(storage.read("credentials"))
        XCTAssertNil(storage.read("proof"))
        let restart = try open(other)
        XCTAssertTrue(restart.serverChanged)
        try await restart.authenticate(email)
        XCTAssertTrue(restart.serverChanged)
        try await restart.authenticate(email, code: "123456")
        XCTAssertEqual(api.requests, ["/auth/email/start", "/auth/email/verify"])
        XCTAssertTrue(restart.signedIn)
        XCTAssertFalse(restart.serverChanged)
        XCTAssertTrue(restart.drafts.isEmpty)
        _ = try await restart.signOut()
        XCTAssertTrue(try open(other).serverChanged)
        let restored = try open(service.origin)
        XCTAssertFalse(restored.serverChanged)
        XCTAssertFalse(restored.signedIn)
        try await restored.authenticate(email, code: "123456")
        XCTAssertEqual(restored.drafts.obj("draft").str("note"), "Saved locally")
        XCTAssertTrue(try restored.cached("/jobs/job").isEmpty)
        _ = try await restored.signOut()
        XCTAssertFalse(try open(other).serverChanged)
    }

    @MainActor func testCleanupRestartRemembersIssuerWithoutKeepingBearer() async throws {
        let service = ServiceStub()
        let original = try service.restore()
        let api = ServerLogin(original.profile)
        let changed = Workspace(origin: other, api: api, storage: BlockedCache(service.storage))
        XCTAssertThrowsError(try changed.restore())
        XCTAssertTrue(changed.cleanupRequired)
        XCTAssertTrue(try service.storage.record("credentials").str("token").isEmpty)
        do {
            try await changed.authenticate(email)
            XCTFail()
        } catch {}
        XCTAssertTrue(api.requests.isEmpty)
        let retry = Workspace(origin: other, api: api, storage: service.storage)
        try retry.restore()
        XCTAssertTrue(retry.serverChanged)
        XCTAssertFalse(retry.cleanupRequired)
        let clean = Workspace(origin: other, api: api, storage: service.storage)
        try clean.restore()
        XCTAssertFalse(clean.serverChanged)
    }

    @MainActor func testSignedOutRestartFindsAQueueWithoutAProfile() async throws {
        let service = ServiceStub()
        let original = try service.restore()
        let note = event("visit", "note", ["text": "Protected note"])
        try original.enqueue([note])
        service.request = { _, _ in throw ServiceError("Expired", status: 401) }
        do {
            try await original.request("/me")
            XCTFail()
        } catch {}
        XCTAssertNil(service.storage.read("credentials"))
        let changed = Workspace(origin: other, api: service, storage: service.storage)
        try changed.restore()
        XCTAssertTrue(changed.serverChanged)
        XCTAssertTrue(changed.queue.isEmpty)
        XCTAssertEqual(try service.restore().queue.first?.id, note.id)
    }
}
