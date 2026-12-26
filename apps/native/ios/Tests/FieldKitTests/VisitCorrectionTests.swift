import XCTest
@testable import FieldKit

final class VisitCorrectionTests:XCTestCase {
    let first:Record = ["kind":"answer","id":"a","seq":3,"payload":["for_card_seq":2,"text":"Running"] as Record]
    let second:Record = ["kind":"answer","id":"b","seq":5,"payload":["for_card_seq":4,"text":"Stopped"] as Record]
    let route = Route(.visit,"visit","job")

    func testDraftStaysWithItsResultAndOnlyASavedEditIsRemoved() throws {
        let a = try XCTUnwrap(latestResult([first]))
        let b = try XCTUnwrap(latestResult([first,second]))
        let fields = [a.field:"Slow", "correct":"Unbound legacy edit","answer-4":"Stopped","note":"Observe"]
        var kept = remainingVisitFields(fields,event("visit","answer",second.obj("payload")))
        XCTAssertNil(b.payload(kept,[:]))
        XCTAssertEqual(a.payload(kept,[:])?.obj("replacement").str("text"),"Slow")
        kept[b.field] = "Off"
        let payload = try XCTUnwrap(b.payload(kept,[:]))
        XCTAssertEqual(payload.str("expected_result_id"),"b")
        XCTAssertEqual(payload.int("corrects_seq"),5)
        XCTAssertEqual(payload.obj("replacement").int("for_card_seq"),4)
        XCTAssertEqual(remainingVisitFields(kept,event("visit","correction",payload)),
                       [a.field:"Slow","correct":"Unbound legacy edit","note":"Observe"])
    }

    func testRepeatedOfflineEditTargetsOriginalAndExpectsMostRecentResult() throws {
        let original = first.adding(["pending":true])
        let a = try XCTUnwrap(latestResult([original]))
        let payload = try XCTUnwrap(a.payload([a.field:"Slow"],[:]))
        XCTAssertEqual(payload.str("corrects_event_id"),"a")
        XCTAssertNil(payload["corrects_seq"])
        let edit:Record = ["id":"edit","kind":"correction","pending":true,"seq":4,"payload":payload]
        let b = try XCTUnwrap(latestResult([original,edit]))
        XCTAssertNil(b.payload([b.field:"  Slow  "],[:]))
        let next = try XCTUnwrap(b.payload([b.field:"Fast"],[:]))
        XCTAssertEqual(next.str("expected_result_id"),"edit")
        XCTAssertEqual(next.str("corrects_event_id"),"a")
        let synced = try XCTUnwrap(latestResult([first,edit]))
        XCTAssertTrue(synced.matches(b))
        XCTAssertEqual(synced.payload([synced.field:"Fast"],[:])?.int("corrects_seq"),3)
        XCTAssertNil(latestResult([first,second,edit]))
        XCTAssertNil(latestResult([first,["kind":"skip"]]))
    }

    func testSameNumberIsNotACorrection() throws {
        let payload:Record = ["for_card_seq":2,"quantity":["value":42,"unit":"Pa"] as Record]
        let reading = try XCTUnwrap(latestResult([first.adding(["kind":"reading","payload":payload])]))
        let specs = ["Pa":UnitSpec(label:"Pa",dimension:"pressure",normal:[0,50],hard:[0,100])]
        XCTAssertNil(reading.payload([reading.field:"42.00"],specs))
        XCTAssertNil(reading.payload([reading.field:"101"],specs))
        XCTAssertTrue(try XCTUnwrap(reading.payload([reading.field:"58"],specs)).obj("replacement").flag("confirmed_out_of_range"))
    }

    @MainActor func testBackKeepsDraftAndCacheChangeStopsStaleButton() async throws {
        let service = ServiceStub(), work = try service.restore()
        let visit:Record = ["id":"visit","job_id":"job","status":"active","events":[first]]
        let job:Record = ["id":"job","assigned_to":"tech","version":1,"status":"in_progress","asset_id":"unit",
                          "asset":["id":"unit"],"session":visit]
        service.request = { path,_ in path == "/jobs/job" ? job : path == "/sessions/visit" ? visit : [:] }
        let model = FieldModel(workspace:work,specs:[:])
        model.signedIn = true
        try await model.open(route)
        let a = try XCTUnwrap(latestResult(model.record.rows("events")))
        model.editingResult = a
        model.set(a.field,"Slow")
        model.back()
        XCTAssertEqual(model.route,route)
        XCTAssertNil(model.editingResult)
        XCTAssertTrue(model.flush())
        XCTAssertEqual(work.drafts.obj(route.draft).str(a.field),"Slow")
        model.editingResult = a
        try work.store(route.path,visit.adding(["events":[first,second]]))
        model.saveCorrection(a)
        while model.busy { await Task.yield() }
        XCTAssertTrue(work.queue.isEmpty)
        XCTAssertEqual(model.editingResult,a)
        XCTAssertEqual(model.field(a.field),"Slow")
        XCTAssertEqual(latestResult(model.record.rows("events"))?.id,"b")
    }

    @MainActor func testSaveRechecksAssignmentAndLatestResultBeforeEnqueue() async throws {
        let work = try ServiceStub().restore()
        let visit:Record = ["id":"visit","job_id":"job","status":"active","events":[first]]
        let job:Record = ["id":"job","assigned_to":"tech","version":1,"status":"in_progress","asset_id":"unit",
                          "asset":["id":"unit"],"session":visit]
        let edit = try XCTUnwrap(latestResult([first]))
        let fields = [edit.field:"Slow","note":"Keep"]
        try work.store(route.path,visit)
        try work.store("/jobs/job",job.adding(["assigned_to":"other"]))
        XCTAssertThrowsError(try work.queueCorrection(route,job,edit,fields,[:]))
        try work.store("/jobs/job",job)
        try work.store(route.path,visit.adding(["events":[first,second]]))
        XCTAssertNil(try work.queueCorrection(route,job,edit,fields,[:]))
        XCTAssertTrue(work.queue.isEmpty)
        let current = try XCTUnwrap(latestResult([first,second]))
        let row = try XCTUnwrap(work.queueCorrection(route,job,current,[current.field:"Off","note":"Keep"],[:]))
        XCTAssertEqual(row.obj("body").obj("payload").str("expected_result_id"),"b")
        XCTAssertEqual(work.drafts.obj(route.draft).str("note"),"Keep")
        XCTAssertNil(work.drafts.obj(route.draft)[current.field])
        XCTAssertNil(try work.queueCorrection(route,job,current,[current.field:"Off"],[:]))
        XCTAssertEqual(work.queue.count,1)
    }
}
