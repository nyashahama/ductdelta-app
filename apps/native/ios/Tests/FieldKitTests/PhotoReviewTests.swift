import XCTest

@testable import FieldKit

final class PhotoReviewTests: XCTestCase {
    private let visit = Route(.visit, "session", "job", 3)
    private let photo = Data([1, 2, 3])

    func testKeepTheReviewedPhotoUntilTheLocalWriteSucceeds() throws {
        for scope in [
            PhotoScope(epoch: 1, route: Route(.start, "job", "unit", 2), purpose: .issue),
            PhotoScope(epoch: 1, route: Route(.identify, "job", "", 2), purpose: .nameplate),
            PhotoScope(epoch: 1, route: visit, purpose: .visitNote),
        ] {
            let picking = PhotoReview().begin(scope)
            let token = try XCTUnwrap(picking.token)
            XCTAssertTrue(picking.pending)
            XCTAssertNil(picking.bytesForUse(token, scope))
            XCTAssertEqual(picking.begin(scope).token, token)
            let review = picking.complete(token, scope, photo)
            XCTAssertEqual(review.purpose, scope.purpose)
            XCTAssertEqual(review.begin(scope).preview, photo)
            XCTAssertEqual(review.complete(token, scope, Data([4])).preview, photo)
            XCTAssertEqual(review.bytesForUse(token, scope), photo)
            XCTAssertEqual(review.bytesForUse(token, scope), photo)
            let saved = review.discard(token, scope)
            XCTAssertFalse(saved.pending)
            XCTAssertNil(saved.preview)
            XCTAssertNil(saved.bytesForUse(token, scope))
        }
    }

    func testCancelOrEmptyResultAllowsRetryAndLateCallbacksCannotTouchIt() throws {
        let scope = PhotoScope(epoch: 1, route: visit, purpose: .visitNote)
        let first = PhotoReview().begin(scope)
        let old = try XCTUnwrap(first.token)
        XCTAssertFalse(first.complete(old, scope, nil).pending)
        XCTAssertFalse(first.complete(old, scope, Data()).pending)
        let retry = first.discard(old, scope).begin(scope)
        let token = try XCTUnwrap(retry.token)
        XCTAssertNotEqual(old, token)
        XCTAssertNil(retry.complete(old, scope, photo).preview)
        let review = retry.complete(token, scope, photo)
        XCTAssertNil(review.bytesForUse(old, scope))
        XCTAssertEqual(review.discard(old, scope).preview, photo)
    }

    func testScopeChecksTheAccountFullRouteAndPurposeAtEveryTransition() throws {
        let scope = PhotoScope(epoch: 1, route: visit, purpose: .inspect(8))
        let picking = PhotoReview().begin(scope)
        let token = try XCTUnwrap(picking.token)
        let review = picking.complete(token, scope, photo)
        let card: Record = ["kind": "inspect", "seq": 8]
        for other in [
            PhotoScope(epoch: 2, route: visit, purpose: .inspect(8)),
            PhotoScope(epoch: 1, route: Route(.log, "session", "job", 3), purpose: .inspect(8)),
            PhotoScope(epoch: 1, route: Route(.visit, "other", "job", 3), purpose: .inspect(8)),
            PhotoScope(epoch: 1, route: Route(.visit, "session", "other", 3), purpose: .inspect(8)),
            PhotoScope(epoch: 1, route: Route(.visit, "session", "job", 4), purpose: .inspect(8)),
            PhotoScope(epoch: 1, route: visit, purpose: .visitNote),
            PhotoScope(epoch: 1, route: visit, purpose: .inspect(9)),
        ] {
            XCTAssertFalse(picking.matches(token, other))
            XCTAssertEqual(picking.begin(other).scope, scope)
            XCTAssertNil(picking.complete(token, other, photo).preview)
            XCTAssertNil(review.bytesForUse(token, other, card))
            XCTAssertEqual(review.discard(token, other).preview, photo)
        }
        XCTAssertNil(review.bytesForUse(token, scope))
        XCTAssertNil(review.bytesForUse(token, scope, ["kind": "ask", "seq": 8]))
        XCTAssertNil(review.bytesForUse(token, scope, ["kind": "inspect", "seq": 9]))
        XCTAssertEqual(review.bytesForUse(token, scope, card), photo)
    }

    func testCannotStartAnInvalidCapture() {
        for purpose: PhotoPurpose in [.issue, .nameplate, .inspect(0)] {
            XCTAssertFalse(PhotoReview().begin(PhotoScope(epoch: 1, route: visit, purpose: purpose)).pending)
        }
    }
}
