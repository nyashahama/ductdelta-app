import XCTest
@testable import FieldKit

final class EvidenceTests:XCTestCase {
    let photo = "/v1/sessions/visit/events/symptom/photos/1"
    let second = "/v1/sessions/visit/events/symptom/photos/2"
    @MainActor func testPreviewsRequireAccessOnEveryOpenAndAreNeverSaved() async throws {
        let service = ServiceStub(), w = try service.restore()
        var downloads = 0
        service.fetch = { _,_ in downloads += 1; return Data([255,216,255,UInt8(downloads),255,217]) }
        try w.store("/sessions/visit",["id":"visit","job_id":"job"])
        let one = try await w.image(photo)
        let two = try await w.image(second)
        XCTAssertNotEqual(one,two)
        let again = try await w.image(photo)
        XCTAssertNotEqual(one,again)
        XCTAssertFalse(service.storage.records.values.contains(one))
        XCTAssertFalse(service.storage.records.values.contains(two))
        let unsaved = try await w.image(photo)
        XCTAssertNotEqual(one,unsaved)
        XCTAssertEqual(downloads,4)
        service.request = { _,_ in throw ServiceError("No access",status:403) }
        do { _ = try await w.get("/sessions/visit"); XCTFail() } catch {}
        let reopened = try service.restore()
        service.fetch = { _,_ in throw URLError(.notConnectedToInternet) }
        do { _ = try await reopened.image(photo); XCTFail("A refused photo was returned") } catch {}
        XCTAssertFalse(service.storage.records.values.contains(one))
        XCTAssertFalse(service.storage.records.values.contains(two))
    }

    @MainActor func testSignedURLNeverCarriesBearerAndOnlyInternalRefusalsExpireLogin() async throws {
        let service = ServiceStub(), w = try service.restore()
        service.fetch = { _,token in XCTAssertTrue(token.isEmpty); throw ServiceError("Expired object URL",status:401) }
        do { _ = try await w.image("https://images.example.test/p"); XCTFail() } catch {}
        XCTAssertTrue(w.signedIn)
        service.fetch = { _,token in XCTAssertEqual(token,"test"); throw ServiceError("Sign in again",status:401) }
        do { _ = try await w.image(photo); XCTFail() } catch {}
        XCTAssertFalse(w.signedIn)
    }

    func testReplyDelayKeepsPreviewsInMemoryOnly() async throws {
        let service = ServiceStub(), w = try await service.restore()
        var calls = 0
        service.fetch = { _,_ in
            calls += 1
            if calls == 1 { throw ServiceError("Wait",status:429,retryAfter:1) }
            return Data([1,2])
        }
        let data = try await w.image("/v1/assets/v/nameplate")
        XCTAssertEqual(calls,2)
        XCTAssertFalse(service.storage.records.values.contains(data))
    }

    func testEvidenceCountLimits() {
        XCTAssertEqual(photoCount(["kind":"photo"]),1)
        XCTAssertEqual(photoCount(["kind":"symptom","payload":["photo_keys":["one","two"]]]),2)
        XCTAssertEqual(photoCount(["kind":"symptom","payload":["photo_keys":Array(repeating:"one",count:11)]]),0)
        XCTAssertEqual(photoCount(["kind":"note","payload":["photo_keys":["one"]]]),0)
    }
}
