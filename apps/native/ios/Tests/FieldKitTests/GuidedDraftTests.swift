import XCTest

@testable import FieldKit

final class GuidedDraftTests: XCTestCase {
    let draft = [
        "_evidence": "old\nclear\naccept\n", "proposal": "Disputed cause", "accepted": "yes",
        "root_cause": "Disputed cause", "action": "Suggested action", "parts": "1", "part0": "Disputed part",
        "qty0": "2", "result": "restored", "restored": "Old result", "symptom": "Fan stalled",
        "notes": "My observation",
    ]

    func testSuggestedDetailsMustNotFollowAnEndedOrUnidentifiedVisit() {
        let revised = reviewRepair(draft, "old\nclear\nupdated\n", false)
        XCTAssertEqual(revised["action"], draft["action"])
        for form in [draft, revised, draft.filter { $0.key != "_evidence" }] {
            for fingerprint in ["\nclear\n\n", "replacement\nclear\naccept\n"] {
                let fresh = reviewRepair(form, fingerprint, false)
                for name in [
                    "root_cause", "proposal", "accepted", "result", "restored", "action", "parts", "part0", "qty0",
                ] {
                    XCTAssertNil(fresh[name], name)
                }
                XCTAssertEqual(fresh["notes"], draft["notes"])
                XCTAssertEqual(fresh["symptom"], draft["symptom"])
                XCTAssertNotNil(fresh["_original"])
                XCTAssertEqual(reviewRepair(fresh, fingerprint, false), fresh)
            }
        }
        let manual = reviewRepair(
            ["action": "My own work", "notes": "Inspection", "_evidence": "old\nclear\n\n"], "\nclear\n\n", false)
        XCTAssertEqual(manual["action"], "My own work")
    }

    func testListAndMigratedPreviewNeverRevealUncheckedGuidance() throws {
        let route = Route(.repair, "job", "unit", 3)
        XCTAssertFalse(draftPreview(route, draft).contains("Disputed"))
        XCTAssertFalse(draftPreview(route, draft.filter { $0.key != "symptom" }).contains("Disputed"))
        XCTAssertEqual(draftPreview(route, ["root_cause": "My own observation"]), "Check job")
        XCTAssertEqual(draftPreview(Route(.new), ["fault": "Freezer failed"]), "No site selected")
        XCTAssertFalse(draftPreview(Route(.reading), ["reading": "123.45"]).contains("123.45"))
        let name = "repair:session:" + uuid7()
        for raw in [
            #"{"proposal":2,"input":{"rootCause":"Disputed","parts":["Disputed"]}}"#,
            #"{"proposal":null,"technicianStopped":true,"input":{"action":"Disputed"}}"#, "Disputed",
        ] {
            let note = EarlierNote(["name": name, "original": raw])
            XCTAssertFalse(note.text.contains("Disputed"))
            XCTAssertFalse(note.canCopy)
        }
        let stopped = EarlierNote([
            "name": name,
            "original":
                #"{"proposal":3,"technicianStopped":true,"form":{"root_cause":"Disputed","notes":"My own note","action":"Disputed"}}"#,
        ])
        XCTAssertTrue(stopped.text.contains("My own note"))
        XCTAssertFalse(stopped.text.contains("Disputed"))
        XCTAssertFalse(stopped.canCopy)
        let manual = EarlierNote(["name": name, "original": #"{"proposal":null,"input":{"notes":"Personal"}}"#])
        XCTAssertTrue(manual.text.contains("Personal"))
        XCTAssertTrue(manual.canCopy)
    }

    @MainActor func testSuspendedReadAndManualRestartWithSameJobRevision() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let route = Route(.repair, "job", "unit", 3)
        try work.saveDraft(route.draft, fields: draft)
        try work.enqueue([event("old", "feedback", ["reason": "unsafe_suggestion", "for_card_seq": 2])])
        try work.discard("old")
        let restored = try api.restore()
        let model = FieldModel(workspace: restored, specs: [:])
        model.signedIn = true
        var visit: Record = ["id": "old", "status": "active", "job_id": "job", "step_count": 0]
        let job: Record = [
            "id": "job", "status": "in_progress", "assigned_to": "tech", "version": 3, "asset_id": "unit",
            "asset": ["id": "unit", "version": 1],
        ]
        api.request = { path, _ in
            XCTAssertFalse(model.repairReady)
            if path == "/jobs/job" { return job.adding(["session": visit]) }
            XCTAssertEqual(path, "/sessions/old")
            return visit.adding(["events": []])
        }
        try await model.open(route)
        XCTAssertTrue(model.repairReady)
        XCTAssertTrue(model.stopped)
        XCTAssertTrue(model.field("root_cause").isEmpty)
        try restored.saveDraft(route.draft, fields: draft)
        visit["status"] = "abandoned"
        try await model.open(route)
        XCTAssertTrue(model.repairReady)
        XCTAssertTrue(model.field("root_cause").isEmpty)
        XCTAssertEqual(model.field("notes"), "My observation")
        XCTAssertNil(restored.drafts.obj(route.draft)["action"])
        XCTAssertThrowsError(try model.reportBody(edit: false))
    }
}
