import XCTest

@testable import FieldKit

final class TransferTests: XCTestCase {
    func testBufferCountsAllChunksEvenWithoutLengthOrWhenLengthIsWrong() throws {
        for length: Int64 in [-1, 2, 4] {
            var response = try TransferBuffer(limit: 4, length: length)
            try response.append(Data([1, 2]))
            try response.append(Data([3, 4]))
            XCTAssertThrowsError(try response.append(Data([5])))
            XCTAssertEqual(response.data, Data([1, 2, 3, 4]))
        }
        XCTAssertThrowsError(try TransferBuffer(limit: 4, length: 5))
    }

    func testSignedObjectPutOnlyForwardsStorageHeaders() throws {
        let headers = try uploadHeaders([
            "Content-Type": "image/jpeg", "If-None-Match": "*", "X-Amz-Meta-Sha256": "ok",
        ])
        XCTAssertEqual(headers.count, 3)
        for name in [
            "Authorization", "proxy-authorization", "Host", "Cookie", "Content-Length", "X-Amz-A\r\nOther",
        ] {
            XCTAssertThrowsError(try uploadHeaders([name: "x"]))
        }
        XCTAssertThrowsError(try uploadHeaders(["Content-Type": "image/jpeg\r\nX: y"]))
        XCTAssertThrowsError(try uploadHeaders(["Content-Type": "image/jpeg", "content-type": "audio/mp4"]))
        XCTAssertThrowsError(try uploadHeaders(["If-None-Match": 42]))
    }
}
