import XCTest

@testable import FieldKit

final class EvidenceTests: XCTestCase {
    let photo = "/v1/sessions/visit/events/symptom/photos/1"
    let second = "/v1/sessions/visit/events/symptom/photos/2"
    @MainActor func testPreviewsRequireAccessOnEveryOpenAndAreNeverSaved() async throws {
        let service = ServiceStub()
        let w = try service.restore()
        var downloads = 0
        service.fetch = { _, _ in
            downloads += 1
            return Data([255, 216, 255, UInt8(downloads), 255, 217])
        }
        try w.store("/sessions/visit", ["id": "visit", "job_id": "job"])
        let one = try await w.image(photo)
        let two = try await w.image(second)
        XCTAssertNotEqual(one, two)
        let again = try await w.image(photo)
        XCTAssertNotEqual(one, again)
        XCTAssertFalse(service.storage.records.values.contains(one))
        XCTAssertFalse(service.storage.records.values.contains(two))
        let unsaved = try await w.image(photo)
        XCTAssertNotEqual(one, unsaved)
        XCTAssertEqual(downloads, 4)
        service.request = { _, _ in throw ServiceError("No access", status: 403) }
        do {
            _ = try await w.get("/sessions/visit")
            XCTFail()
        } catch {}
        let reopened = try service.restore()
        service.fetch = { _, _ in throw URLError(.notConnectedToInternet) }
        do {
            _ = try await reopened.image(photo)
            XCTFail("A refused photo was returned")
        } catch {}
        XCTAssertFalse(service.storage.records.values.contains(one))
        XCTAssertFalse(service.storage.records.values.contains(two))
    }

    @MainActor func testSignedURLNeverCarriesBearerAndOnlyInternalRefusalsExpireLogin() async throws {
        let service = ServiceStub()
        let w = try service.restore()
        service.fetch = { _, token in
            XCTAssertTrue(token.isEmpty)
            throw ServiceError("Expired object URL", status: 401)
        }
        do {
            _ = try await w.image("https://images.example.test/p")
            XCTFail()
        } catch {}
        XCTAssertTrue(w.signedIn)
        service.fetch = { _, token in
            XCTAssertEqual(token, "test")
            throw ServiceError("Sign in again", status: 401)
        }
        do {
            _ = try await w.image(photo)
            XCTFail()
        } catch {}
        XCTAssertFalse(w.signedIn)
    }

    func testReplyDelayKeepsPreviewsInMemoryOnly() async throws {
        let service = ServiceStub()
        let w = try await service.restore()
        var calls = 0
        service.fetch = { _, _ in
            calls += 1
            if calls == 1 { throw ServiceError("Wait", status: 429, retryAfter: 1) }
            return Data([1, 2])
        }
        let data = try await w.image("/v1/assets/v/nameplate")
        XCTAssertEqual(calls, 2)
        XCTAssertFalse(service.storage.records.values.contains(data))
    }

    func testGalleryFreezesVisitOrderAndKeepsStepAndIssuePhotosSeparate() throws {
        let issue: Record = [
            "id": "symptom", "kind": "symptom", "seq": 1, "payload": ["photo_keys": ["f1", "f2"]],
        ]
        let a: Record = ["id": "a", "kind": "photo", "seq": 2]
        let b: Record = ["id": "b", "kind": "photo", "seq": 4, "payload": ["for_card_seq": 3]]
        let c: Record = ["id": "c", "kind": "photo", "seq": 5, "pending": true]
        let pending: Record = ["id": "change", "resource_id": "visit", "body": c, "blob": "photo"]
        let events = [issue, b, c, a]
        let photos = try XCTUnwrap(photoGallery("visit", events, c, 1, [pending]))
        XCTAssertEqual(photos.entries.map(\.event), ["a", "c"])
        XCTAssertEqual(photos.entries.last?.change, "change")
        XCTAssertEqual(photos.label, "Visit photo 2 of 2")
        XCTAssertEqual(photoGallery("visit", events, b, 1, [pending])?.label, "Step photo")
        let fault = try XCTUnwrap(photoGallery("visit", events, issue, 2, [pending]))
        XCTAssertEqual(fault.entries.map(\.address), [photo, second])
        XCTAssertEqual(fault.label, "Issue photo 2 of 2")
        XCTAssertNil(photoGallery("other", events, c, 1, [pending]))
        XCTAssertNil(photoGallery("visit", events, issue, 3, [pending]))
        XCTAssertNil(photoGallery("../bad", events, a, 1, [pending]))
    }

    func testEvidenceCountLimits() {
        XCTAssertEqual(photoCount(["kind": "photo"]), 1)
        XCTAssertEqual(photoCount(["kind": "symptom", "payload": ["photo_keys": ["one", "two"]]]), 2)
        XCTAssertEqual(
            photoCount(["kind": "symptom", "payload": ["photo_keys": Array(repeating: "one", count: 11)]]), 0)
        XCTAssertEqual(photoCount(["kind": "note", "payload": ["photo_keys": ["one"]]]), 0)
    }
}
