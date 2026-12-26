import XCTest
@testable import FieldKit
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

private final class TestStorage: Storage {
    var records: [String: Data] = [:]
    func read(_ key: String) -> Data? { records[key] }
    func write(_ key: String, _ data: Data?) { records[key] = data }
    func clear(_ scope: String) { records = records.filter { !$0.key.hasPrefix(scope + "\n") && $0.key != scope } }
}

final class LiveTests: XCTestCase {
    // Only the isolated, loopback field-day harness provides this test inbox.
    @MainActor
    func testFieldDay() async throws {
        guard let origin = ProcessInfo.processInfo.environment["FIELD_FIXTURE"],
              allowedOrigin(origin, debug: true), origin.hasPrefix("http://127.0.0.1:") else {
            throw XCTSkip("Requires the disposable field-day API")
        }
        let api = API(origin: origin, debug: true)
        let storage = TestStorage()
        let field = Workspace(origin: origin, api: api, storage: storage)
        let email = "alex@example.test"
        try await field.authenticate(email)
        let inbox = try XCTUnwrap(URL(string: origin + "/__e2e/code?email=alex%40example.test"))
        let (code, _) = try await URLSession.shared.data(from: inbox)
        try await field.authenticate(email, code: String(decoding: code, as: UTF8.self))
        try await field.refreshAccount()
        XCTAssertTrue(field.signedIn)
        let day = try await field.get(dayPath)
        let unit = try XCTUnwrap(day.rows("items").first { !$0.str("asset_id").isEmpty })
        let job = try await field.get("/jobs/" + unit.id)
        XCTAssertEqual(job.id, unit.id)
        let asset = try await field.get("/assets/" + job.str("asset_id"))
        let manuals = try await field.get("/library/prefetch?asset_ids=" + asset.id)
        let page = try XCTUnwrap(manuals.rows("pages").first)
        let image = try await field.image(page.id, address: page.str("image_url"))
        XCTAssertFalse(image.isEmpty)
        let jobID = uuid7()
        try field.saveDraft("new", fields: ["reported_fault": "Synthetic test"])
        try field.enqueue([change(jobID, "/jobs", ["id": jobID, "reported_fault": "Synthetic test"])], draft: "new")
        let restored = Workspace(origin: origin, api: api, storage: storage)
        try restored.restore()
        XCTAssertTrue(restored.drafts.isEmpty)
        XCTAssertEqual(restored.queue.count, 1)
        try await restored.sync()
        XCTAssertTrue(restored.queue.isEmpty, restored.queue.first?.str("error") ?? "pending")
        let created = try await restored.get("/jobs/" + jobID)
        try restored.enqueue([change(jobID, "/jobs/" + jobID + "/cancel", [:], version: created.int("version"))])
        try await restored.sync()
        XCTAssertTrue(restored.queue.isEmpty)
        let cancelled = try await restored.get("/jobs/" + jobID)
        XCTAssertEqual(cancelled.str("status"), "cancelled")
        let revoked = try await restored.signOut()
        XCTAssertTrue(revoked)
        XCTAssertFalse(restored.signedIn)
        XCTAssertNil(storage.read("credentials"))
    }
}
