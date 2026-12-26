import XCTest

@testable import FieldKit

final class DraftGalleryTests: XCTestCase {
    let route = Route(.start, "job", "unit", 1)
    let job: Record = [
        "id": "job", "version": 1, "status": "open", "assigned_to": "tech",
        "asset_id": "unit", "asset": ["id": "unit"],
    ]

    @MainActor func testKeepTheSelectedPhotoAndRecheckLocalAccessOnEachOpen() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store(route.path, job)
        var fields = ["symptom": "Ice on line"]
        for value: UInt8 in [1, 2, 3] { fields = try work.stageIssuePhoto(route, fields, Data([value])) }
        let file = try XCTUnwrap(fields["_issuePhoto2"])
        let gallery = try XCTUnwrap(work.draftGallery(route, file))
        XCTAssertEqual(gallery.label, "Issue photo 3 of 3")
        XCTAssertEqual(Set(gallery.entries.map(\.key)).count, 3)
        XCTAssertTrue(gallery.entries.allSatisfy { $0.address.isEmpty })
        for (index, entry) in gallery.entries.enumerated() {
            XCTAssertEqual(try work.draftImage(entry), Data([UInt8(index + 1)]))
        }
        XCTAssertNil(work.draftGallery(route, uuid7()))
        XCTAssertNil(work.draftGallery(Route(.start, "different", "unit", 1), file))
        fields = removingPhoto(fields, "issuePhoto1")
        try work.saveDraft(route.draft, fields: fields)
        XCTAssertThrowsError(try work.draftImage(gallery.entries[1]))
        XCTAssertThrowsError(try work.draftImage(gallery.entries[2]))
        let updated = try XCTUnwrap(work.draftGallery(route, file))
        XCTAssertEqual(updated.label, "Issue photo 2 of 2")
        XCTAssertEqual(try work.draftImage(updated.entries[1]), Data([3]))
        try work.store(route.path, job.adding(["assigned_to": "other", "version": 2]))
        XCTAssertThrowsError(try work.draftImage(updated.entries[0]))
        XCTAssertTrue(work.queue.isEmpty)
    }
}
