import XCTest
@testable import FieldKit

final class EvidenceTests:XCTestCase {
    let photo = "/v1/sessions/visit/events/symptom/photos/1"
    let second = "/v1/sessions/visit/events/symptom/photos/2"
    @MainActor func testEachPhotoIsScopedToItsVisitAndRefusalClearsTheCopy() async throws {
        let service = ServiceStub(), w = try service.restore()
        var downloads = 0
        service.fetch = { _,_ in downloads += 1; return Data([255,216,255,UInt8(downloads),255,217]) }
        try w.store("/sessions/visit",["id":"visit","job_id":"job"])
        let one = try await w.image("symptom",address:photo)
        let two = try await w.image("symptom",address:second)
        XCTAssertNotEqual(one,two)
        let again = try await w.image("symptom",address:photo)
        XCTAssertEqual(one,again)
        let unsaved = try await w.image("symptom",address:photo,save:false)
        XCTAssertNotEqual(one,unsaved)
        XCTAssertEqual(downloads,3)
        service.request = { _,_ in throw ServiceError("No access",status:403) }
        do { _ = try await w.get("/sessions/visit"); XCTFail() } catch {}
        let reopened = try service.restore()
        service.fetch = { _,_ in throw URLError(.notConnectedToInternet) }
        do { _ = try await reopened.image("symptom",address:photo); XCTFail("A refused photo was returned") } catch {}
        XCTAssertFalse(service.storage.records.values.contains(one))
        XCTAssertFalse(service.storage.records.values.contains(two))
    }

    @MainActor func testSignedURLNeverCarriesBearerAndOnlyInternalRefusalsExpireLogin() async throws {
        let service = ServiceStub(), w = try service.restore()
        service.fetch = { _,token in XCTAssertTrue(token.isEmpty); throw ServiceError("Expired object URL",status:401) }
        do { _ = try await w.image("p",address:"https://images.example.test/p",save:false); XCTFail() } catch {}
        XCTAssertTrue(w.signedIn)
        service.fetch = { _,token in XCTAssertEqual(token,"test"); throw ServiceError("Sign in again",status:401) }
        do { _ = try await w.image("symptom",address:photo); XCTFail() } catch {}
        XCTAssertFalse(w.signedIn)
    }

    func testEvidenceCountLimits() {
        XCTAssertEqual(photoCount(["kind":"photo"]),1)
        XCTAssertEqual(photoCount(["kind":"symptom","payload":["photo_keys":["one","two"]]]),2)
        XCTAssertEqual(photoCount(["kind":"symptom","payload":["photo_keys":Array(repeating:"one",count:11)]]),0)
        XCTAssertEqual(photoCount(["kind":"note","payload":["photo_keys":["one"]]]),0)
    }
}
