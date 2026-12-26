import XCTest
@testable import FieldKit

final class ConflictReviewTests:XCTestCase {
    let job:Record = ["id":"job","assigned_to":"tech","status":"open","version":3]
    let unit:Record = ["id":"unit","manufacturer_text":"North","model_text":"M","serial":"A_09","site_id":"site"]
    let report:Record = [
        "id":"private-report-id","accepted_brain_conclusion":false,"root_cause":"Fuse","action":"Replaced",
        "service_result":"restored","notes":"Verification: Test failed\nDo not restart","fault_codes":["F1","F2"],
        "parts_used":[["part_number":"a_03","quantity":2.5,"description":"Fuse"] as Record],
        "refrigerant":[["refrigerant":"R-410A","recovered_lb":0,"charged_lb":1.25] as Record]
    ]
    var assigned:Record { job.adding(["asset_id":"unit","asset":unit]) }

    func rejected(_ row:Record,_ status:Int = 422) -> Record {
        row.adding(["status":status,"error":"Review"])
    }

    func testOnlyTheDisplayedRefusalCanBecomeANewJob() throws {
        let original = change("job","/jobs",["id":"job","reported_fault":"Motor  2"])
        let row = rejected(original)
        let draft = try XCTUnwrap(conflictDraft(row,[row],[:],"tech",[:],[:]))
        XCTAssertEqual(draft.route,Route(.new))
        XCTAssertEqual(draft.fields,["fault":"Motor  2"])
        XCTAssertEqual(draft.removeIDs,[row.id])
        XCTAssertTrue(draft.removeDraft.isEmpty)
        XCTAssertNil(conflictReview(original))
        XCTAssertNil(conflictDraft(row,[row],[draft.route.draft:["fault":"New"]],"tech",[:],[:]))
        XCTAssertNil(conflictDraft(row,[row],[:],"",[:],[:]))
        for rows in [[original],[row,row],[row,change("job","/jobs/job/cancel",[:])],
                     [row.adding(["body":["id":"job","reported_fault":"Changed"]])]] {
            XCTAssertNil(conflictDraft(row,rows,[:],"tech",[:],[:]))
        }
        for code in [403,404,408,409,412,424,429,503] {
            let other = rejected(original,code)
            XCTAssertNil(conflictDraft(other,[other],[:],"tech",[:],[:]))
        }
    }

    func testNewJobMovesOnlyItsOriginalSiteChoice() throws {
        let id = uuid7(), siteID = uuid7(), key = Route(.identify,id,"",1).draft
        let site:Record = ["id":siteID,"name":"Depot","address":"West","version":2]
        let row = rejected(change(id,"/jobs",["id":id]).adding(["site_preview":site]))
        let fields = ["site":"Depot","address":"West","siteId":siteID,"selectedSite":"Depot","siteVersion":"2"]
        let handoff = fields.merging(["_jobSite":id,"mode":"new"]) { _,value in value }
        let draft = try XCTUnwrap(conflictDraft(row,[row],[key:handoff],"tech",[:],[:]))
        XCTAssertEqual(draft.route,Route(.new))
        XCTAssertEqual(draft.removeDraft,key)
        XCTAssertEqual(draft.fields,fields)
        for extra in [["_jobSite":"other"],["address":"Edited"],["serial":"Saved unit"]] {
            let changed = handoff.merging(extra) { _,value in value }
            XCTAssertNil(conflictDraft(row,[row],[key:changed],"tech",[:],[:]))
        }
        XCTAssertNil(conflictDraft(row,[row],[:],"tech",[:],[:]))
    }

    func testUnitAndItsExactHeldSelectionMoveTogether() throws {
        let row = rejected(change("job","/assets",unit),409)
        let link = change("job","/jobs/job",["asset_id":"unit"],method:"PATCH",version:3)
            .adding(["unit_preview":unit.adding(["site_name":"Ridge","site_address":"West"])])
        let draft = try XCTUnwrap(conflictDraft(row,[row,link],[:],"tech",job,[:]))
        XCTAssertEqual(draft.route,Route(.identify,"job","",3))
        XCTAssertEqual(draft.removeIDs,[row.id,link.id])
        XCTAssertEqual(draft.fields["mode"],"existing")
        XCTAssertEqual(draft.fields["unit"],"A_09")
        XCTAssertEqual(draft.fields["manufacturer"],"North")
        XCTAssertEqual(draft.fields["selectedSite"],"Ridge")
        XCTAssertEqual(draft.fields["siteId"],"site")
        XCTAssertNil(conflictDraft(row,[row,link],[:],"other",job,[:]))
        XCTAssertNil(conflictDraft(row,[row,link],[:],"tech",job.adding(["version":4]),[:]))
        let photo = row.adding(["blob":"photo"])
        XCTAssertNil(conflictDraft(photo,[photo,link],[:],"tech",job,[:]))
        for rows in [[link,row],[row],[row,link,change("job","/jobs/job/close",[:])],
                     [row,link.adding(["body":["asset_id":"other"]])],[row,rejected(link,412)],
                     [row,link.adding(["unit_preview":unit.adding(["serial":"mismatch"])])]] {
            XCTAssertNil(conflictDraft(row,rows,[:],"tech",job,[:]))
        }
    }

    func testRefusedReportKeepsWorkButRequiresANewDecision() throws {
        let body:Record = ["expected_asset_id":"unit","expected_fix_count":0,"fix_record":report]
        let row = rejected(change("job","/jobs/job/close",body))
        let text = try XCTUnwrap(conflictReview(row)).text
        for value in ["Needs review","Do not restart","a_03","1.25","F2"] { XCTAssertTrue(text.contains(value)) }
        XCTAssertFalse(text.contains("private-report-id"))
        let draft = try XCTUnwrap(conflictDraft(row,[row],[:],"tech",assigned,[:]))
        XCTAssertEqual(draft.route,Route(.repair,"job","unit",3))
        XCTAssertEqual(draft.fields["qty0"],"2.5")
        XCTAssertEqual(draft.fields["charged0"],"1.25")
        XCTAssertEqual(draft.fields["codes"],"F1, F2")
        XCTAssertEqual(draft.fields["notes"],"Do not restart")
        for key in ["id","result","restored","accepted","after","proposal"] { XCTAssertNil(draft.fields[key]) }
        for changed in [assigned.adding(["assigned_to":"other"]),assigned.adding(["asset_id":"other"]),
                        assigned.adding(["fix_record_ids":["new"]]),assigned.adding(["status":"closed"])] {
            XCTAssertNil(conflictDraft(row,[row],[:],"tech",changed,[:]))
        }
        for extra:Record in [["new_field":"unknown"],["accepted_brain_conclusion":true],["parts_used":["broken"]],["notes":42]] {
            let unsafe = rejected(change("job","/jobs/job/close",body.adding(["fix_record":report.adding(extra)])))
            XCTAssertNil(conflictDraft(unsafe,[unsafe],[:],"tech",assigned,[:]))
        }
    }

    func testVisitAndReportEditNeverRetarget() throws {
        let visit:Record = ["id":"visit","job_id":"job","status":"active"]
        let current = assigned.adding(["session":visit])
        let row = rejected(change("visit","/sessions/visit/close",["fix_record":report]))
        XCTAssertEqual(conflictReview(row)?.session,"visit")
        XCTAssertEqual(conflictDraft(row,[row],[:],"tech",current,visit)?.route,Route(.repair,"job","unit",3))
        XCTAssertNil(conflictDraft(row,[row],[:],"tech",current,visit.adding(["job_id":"other"])))
        XCTAssertNil(conflictDraft(row,[row],[:],"tech",assigned,visit))
        let patch = report.filter { !["id","accepted_brain_conclusion"].contains($0.key) }
        let edit = rejected(change("fix","/fix-records/fix",patch,method:"PATCH",version:2))
        let saved:Record = ["id":"fix","confirmed_by":"tech","job_id":"job","asset_id":"unit","version":2,
                            "editable_until":"2099-05-01T00:00:00Z"]
        XCTAssertEqual(conflictDraft(edit,[edit],[:],"tech",assigned,[:],saved)?.route,Route(.edit,"fix","unit",2))
        for changed in [saved.adding(["version":3]),saved.adding(["confirmed_by":"other"]),saved.adding(["reviewed_at":"today"])] {
            XCTAssertNil(conflictDraft(edit,[edit],[:],"tech",assigned,[:],changed))
        }
    }

    func testUnknownChangesRemainReviewableWithoutExposingKeys() throws {
        let row = rejected(event("visit","photo",["key":"private/object","text":"Field observation"]),409)
        let review = try XCTUnwrap(conflictReview(row))
        XCTAssertFalse(review.canRecover)
        XCTAssertTrue(review.text.contains("Field observation"))
        XCTAssertFalse(review.text.contains("private/object"))
        XCTAssertFalse(review.text.contains(row.id))
        XCTAssertNil(conflictDraft(row,[row],[:],"tech",assigned,[:]))
    }
}
