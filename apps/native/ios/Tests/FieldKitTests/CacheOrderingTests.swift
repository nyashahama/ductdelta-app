import XCTest
@testable import FieldKit

final class CacheOrderingTests:XCTestCase {
    private let storage = TestStorage()
    private func open() -> ReadCache { ReadCache(storage,"cache","tech") }
    private let visit:Record = ["id":"visit","job_id":"work","status":"active"]
    private let report:Record = ["id":"report","job_id":"work","version":1]
    private let job:Record = ["id":"work","version":1,"assigned_to":"tech"]

    func testVisitRefusalAfterEarlierReadCommitsAlsoRemovesRepliesAndSummary() throws {
        let cache = open()
        try cache.write("/jobs/work",job.adding(["session":visit]))
        try cache.write("/sessions/visit/help",["requests":[["id":"answer"]]])
        try cache.write("/fix-records/report",report)
        let read = cache.begin()
        let stream = cache.begin()
        try cache.write("/sessions/visit",visit,ticket:read)
        try cache.invalidate("/sessions/visit",stream)
        XCTAssertTrue(try cache.read("/sessions/visit").isEmpty)
        let again = open()
        XCTAssertTrue(try again.read("/sessions/visit").isEmpty)
        XCTAssertTrue(try again.read("/sessions/visit/help").isEmpty)
        let parent = try again.read("/jobs/work")
        XCTAssertEqual(parent.id,"work")
        XCTAssertTrue(parent.obj("session").isEmpty)
        XCTAssertEqual(try again.read("/fix-records/report").id,"report")
    }

    func testJobRefusalAfterEarlierDayReadRemovesItsSavedChildren() throws {
        let cache = open()
        try cache.write("/sessions/visit",visit)
        try cache.write("/fix-records/report",report)
        try cache.write("/sessions/other",["id":"other","job_id":"second"])
        let day = cache.begin()
        let denied = cache.begin()
        try cache.write(dayPath,["items":[job,job.adding(["id":"second"])]],ticket:day)
        try cache.invalidate("/jobs/work",denied)
        let again = open()
        for path in ["/jobs/work","/sessions/visit","/fix-records/report"] {
            XCTAssertTrue(try again.read(path).isEmpty,path)
        }
        XCTAssertEqual(try again.read(dayPath).rows("items").map(\.id),["second"])
        XCTAssertEqual(try again.read("/sessions/other").id,"other")
    }

    func testLocalDayRewriteCannotRenewAccessToAnUnrelatedJob() throws {
        let cache = open()
        try cache.write(dayPath,["items":[job]],ticket:cache.begin())
        let denied = cache.begin()
        let changed = job.adding(["id":"second","version":2])
        try cache.write("/jobs/second",changed)
        try cache.write(dayPath,["items":[job,changed]])
        try cache.invalidate("/jobs/work",denied)
        XCTAssertEqual(try open().read(dayPath).rows("items").map(\.id),["second"])
    }

    func testEarlierDetailAndReportReadsCannotOverrideNewerRefusals() throws {
        let cache = open()
        for (path,row) in [("/fix-records/report",report),("/jobs/work",job)] {
            let read = cache.begin()
            let denied = cache.begin()
            try cache.write(path,row,ticket:read)
            try cache.invalidate(path,denied)
            XCTAssertTrue(try open().read(path).isEmpty,path)
        }
    }

    func testOlderRefusalKeepsNewerReadAndReceiptEvenAfterLateMerge() throws {
        let cache = open()
        let old = cache.begin()
        let denied = cache.begin()
        try cache.write("/sessions/visit",visit.adding(["step_count":2]),ticket:cache.begin())
        try cache.write("/sessions/visit",visit,ticket:old)
        try cache.write("/fix-records/report",report)
        try cache.invalidate("/sessions/visit",denied)
        try cache.invalidate("/fix-records/report",denied)
        let again = open()
        XCTAssertEqual(try again.read("/sessions/visit").int("step_count"),2)
        XCTAssertEqual(try again.read("/fix-records/report").id,"report")
    }

    func testNewerDayAndReplyReadsSurviveOlderRefusals() throws {
        let cache = open()
        let denied = cache.begin()
        let replies = "/sessions/visit/help"
        try cache.write(dayPath,["items":[job]],ticket:cache.begin())
        try cache.write(replies,["requests":[["id":"answer"]]],ticket:cache.begin())
        try cache.invalidate(dayPath,denied)
        try cache.invalidate(replies,denied)
        let again = open()
        XCTAssertEqual(try again.read(dayPath).rows("items").map(\.id),["work"])
        XCTAssertEqual(try again.read(replies).rows("requests").map(\.id),["answer"])
    }
}
