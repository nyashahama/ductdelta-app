import XCTest

@testable import FieldKit

final class DirectoryAccessTests: XCTestCase {
    private let site: Record = ["id": "s", "name": "North Shop", "address": "123 Oak Ave", "version": 1]
    private let asset: Record = [
        "id": "u", "site_id": "s", "site_name": "North Shop", "site_version": 1, "serial": "S-123", "version": 1,
    ]

    @MainActor func testAFailedDirectoryReadHidesOtherTermsButNotAssignedWorkUntilSuccess() async throws {
        for path in ["/sites", "/assets"] {
            for status in [403, 404, 410] {
                let api = ServiceStub()
                let work = try api.restore()
                let row = path == "/assets" ? asset : site
                try work.store(
                    "/jobs/j", ["id": "j", "asset_id": "u", "asset": asset, "version": 1, "assigned_to": "tech"])
                try work.store("/sites/s", site)
                let other = path + "?q=123&limit=50"
                let first = try work.cached(other)
                XCTAssertEqual(first.rows("items").map(\.id), [row.id])
                api.request = { _, _ in throw ServiceError("No directory", status: status) }
                do {
                    _ = try await work.get(path + "?q=North&cursor=page2")
                    XCTFail()
                } catch let issue as ServiceError { XCTAssertEqual(issue.status, status) }
                XCTAssertTrue(try work.cached(path).isEmpty)
                XCTAssertTrue(try work.restored(other, first).rows("items").isEmpty)
                XCTAssertEqual(try work.cached("/jobs/j").obj("asset").str("site_name"), "North Shop")
                api.request = { _, _ in throw URLError(.notConnectedToInternet) }
                do {
                    _ = try await work.get(other)
                    XCTFail()
                } catch is URLError {}
                try work.store(path, ["items": [row]])
                XCTAssertTrue(try work.cached(other).isEmpty)
                api.request = { _, _ in ["items": [row]] }
                _ = try await work.get(path + "?q=Shop")
                XCTAssertEqual(try work.cached(other).rows("items").map(\.id), [row.id])
            }
        }
    }

    @MainActor func testNewerDirectoryReadOutranksEarlierRefusal() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        api.request = { [self] path, _ in
            if path == "/sites?q=North" {
                _ = try await work.get("/sites?q=Oak")
                throw ServiceError("Earlier refusal", status: 403)
            }
            return ["items": [site]]
        }
        _ = try? await work.get("/sites?q=North")
        XCTAssertEqual(try work.cached("/sites?q=North").rows("items").map(\.id), ["s"])
    }
}
