import XCTest
@testable import FieldKit

final class ReportSafetyTests: XCTestCase {
    func testCorrectedReadingPreservesBothChecksButRetiresUndo() {
        let draft = ["_evidence":"original","result":"restored","restored":"Ran two cycles",
                     "unverified":"No power on arrival","after":"","previousAfter":"48.5","notes":"Filter dirty"]
        let reviewed = reviewRepair(draft,"corrected",false)
        XCTAssertNil(reviewed["result"])
        XCTAssertNil(reviewed["previousAfter"])
        for key in ["restored","unverified","notes"] { XCTAssertEqual(reviewed[key],draft[key]) }
        XCTAssertEqual(reviewRepair(reviewed,"corrected",false),reviewed)
    }

    func testSafetyStopAfterCorrectionStillWithholdsDisputedSuggestion() {
        let draft = ["_evidence":"original","proposal":"Fan motor","accepted":"yes","root_cause":"Fan motor",
                     "action":"Replace motor","parts":"1","part0":"M-1","qty0":"1","notes":"Fan stalled"]
        let corrected = reviewRepair(draft,"corrected",false)
        let stopped = reviewRepair(corrected,"held",true)
        for key in ["root_cause","action","part0","qty0","accepted","result"] { XCTAssertNil(stopped[key],key) }
        XCTAssertEqual(stopped["notes"],draft["notes"])
        XCTAssertNotNil(stopped["_original"])
        XCTAssertEqual(stopped["_original"],corrected["_original"])
    }

    private var proposal: Record {
        let citation:Record = ["source":"page","id":"page","claim":"Fan motor","verified":true]
        let conclusion:Record = ["cause":"Fan motor","action":"Replace motor","confidence":0.8]
        let card:Record = ["kind":"conclude","title":"Motor fault","instruction":"Review the motor",
                           "citations":[citation],"conclusion":conclusion]
        let payload:Record = ["step_number":1,"for_seq":1,"card":card,
                              "validation":["evidence_reviewed":true,"unverified_claims":false,"escalation":false]]
        let events:[Record] = [["seq":1,"kind":"symptom","payload":["text":"Fan stalled"]],
                               ["seq":2,"kind":"step_card","payload":payload]]
        return ["id":"visit","job_id":"job","status":"concluded","step_count":1,"events":events]
    }

    private var accepted: Record {
        let decision:Record = ["seq":3,"kind":"conclusion_accepted","payload":["card_seq":2]]
        return proposal.adding(["events":proposal.rows("events") + [decision]])
    }

    func testOnlyAnExplicitQueuedAcceptanceOfThisCardCanSupplyTheCause() {
        func queued(_ seq:Int,_ decision:String) -> Record {
            change("visit","/sessions/visit/conclusion",["event_id":uuid7(),"card_seq":seq,"decision":decision])
        }
        let accept = queued(2,"accept")
        XCTAssertNil(acceptedCause(proposal))
        XCTAssertEqual(acceptedCause(sessionView(proposal,[accept])),"Fan motor")
        XCTAssertNil(acceptedCause(sessionView(proposal,[queued(1,"accept")])))
        XCTAssertNil(acceptedCause(sessionView(proposal,[queued(2,"reject")])))
        XCTAssertNil(acceptedCause(sessionView(proposal,[accept.adding(["status":409,"error":"Changed"])])))
    }

    func testFeedbackOnlyWithdrawsAcceptanceForAnAlternativeOrSafetyStop() {
        func feedback(_ reason:String,_ alternative:Bool) -> Record {
            let payload:Record = ["for_card_seq":2,"reason":reason,"request_alternative":alternative]
            return sessionView(accepted,[event("visit","feedback",payload)])
        }
        XCTAssertEqual(acceptedCause(accepted),"Fan motor")
        XCTAssertEqual(acceptedCause(feedback("other",false)),"Fan motor")
        XCTAssertNil(acceptedCause(feedback("other",true)))
        XCTAssertNil(acceptedCause(feedback("unsafe_suggestion",false)))
    }

    @MainActor func testNewProposalWithSameCauseRequiresFreshReportDecision() async throws {
        let model = FieldModel(workspace:try ServiceStub().restore(),specs:[:])
        model.results = accepted
        let draft = ["_evidence":model.evidenceKey,"proposal":"Fan motor","accepted":"yes","result":"restored"]
        var events = accepted.rows("events")
        events.append(["seq":4,"kind":"conclusion_rejected","payload":["card_seq":2,"reason":"Review again"] as Record])
        let updated = events[1].obj("payload").adding(["step_number":2,"for_seq":4])
        events.append(["seq":5,"kind":"step_card","payload":updated])
        events.append(["seq":6,"kind":"conclusion_accepted","payload":["card_seq":5]])
        model.results = accepted.adding(["events":events,"step_count":2])
        XCTAssertEqual(acceptedCause(model.results),"Fan motor")
        let reviewed = reviewRepair(draft,model.evidenceKey,false)
        XCTAssertNil(reviewed["result"])
        XCTAssertNil(reviewed["accepted"])
    }

    @MainActor func testLegacyCheckIsStillAvailableToTheEditorWithoutSelectingAResult() async throws {
        let model = FieldModel(workspace:try ServiceStub().restore(),specs:[:])
        model.prefill(["root_cause":"Fuse","action":"Replaced fuse","notes":"Verification: Fan started\nPrivate"])
        XCTAssertTrue(model.field("result").isEmpty)
        XCTAssertEqual(model.field("notes"),"Private")
        XCTAssertTrue(model.fields.values.contains("Fan started"))
    }

    @MainActor func testChangingResultCannotReuseTheReasonWithDifferentCaseOrSpacing() async throws {
        let model = FieldModel(workspace:try ServiceStub().restore(),specs:[:])
        model.record = ["root_cause":"Fuse","action":"Replaced fuse","service_result":"unverified",
                        "notes":"Verification: Site locked\nPrivate"]
        model.prefill(model.record)
        model.set("result","restored")
        model.set("restored","SITE   locked")
        XCTAssertThrowsError(try model.reportBody(edit:true))
        model.set("restored","Fan started")
        XCTAssertEqual(try model.reportBody(edit:true).str("notes"),"Verification: Fan started\nPrivate")
    }

    @MainActor func testTextEditPreservesRepeatedCodesInOrder() async throws {
        let model = FieldModel(workspace:try ServiceStub().restore(),specs:[:])
        let codes = ["E1","E2","E1"]
        model.record = ["root_cause":"Fuse","action":"Replaced fuse","service_result":"restored",
                        "notes":"Verification: Fan started","fault_codes":codes]
        model.prefill(model.record)
        model.set("notes","Checked panel")
        XCTAssertEqual(try model.reportBody(edit:true).strings("fault_codes"),codes)
    }

    @MainActor func testAbandonedDiagnosisCannotSupplyAManualReportsSymptom() async throws {
        let model = FieldModel(workspace:try ServiceStub().restore(),specs:[:])
        model.record = ["id":"job","session":["id":"visit","job_id":"job","status":"abandoned"]]
        model.fields = ["root_cause":"Fuse","action":"Replaced fuse","result":"restored","restored":"Fan started"]
        XCTAssertThrowsError(try model.reportBody(edit:false))
        model.set("symptom","Fan stalled")
        let manual = try model.reportBody(edit:false)
        XCTAssertEqual(manual.str("symptom"),"Fan stalled")
        XCTAssertEqual(manual.bool("accepted_brain_conclusion"),false)
    }

    @MainActor func testCloseChecksPartAndRefrigerantCountsAfterRemovals() async throws {
        let model = FieldModel(workspace:try ServiceStub().restore(),specs:[:])
        model.record = ["id":"job","reported_fault":"Fan stalled"]
        model.fields = ["root_cause":"Fuse","action":"Replaced fuse","result":"restored","restored":"Fan started",
                        "parts":"31","gas":"6","removeGas0":"yes"]
        for i in 0..<31 {
            model.set("part\(i)","P-\(i)")
            model.set("qty\(i)","1,25")
        }
        for i in 0..<6 {
            model.set("type\(i)","R-410A")
            model.set("charged\(i)","0.25")
            model.set("recovered\(i)","0")
        }
        XCTAssertThrowsError(try model.reportBody(edit:false))
        model.set("removePart0","yes")
        let valid = try model.reportBody(edit:false)
        XCTAssertEqual(valid.rows("parts_used").count,30)
        XCTAssertEqual(valid.rows("refrigerant").count,5)
        model.set("removeGas0","")
        XCTAssertThrowsError(try model.reportBody(edit:false))
    }
}
