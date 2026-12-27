import XCTest

@testable import FieldKit

final class RecoverNoteTests: XCTestCase {
    private let job = uuid7(), unit = uuid7(), visit = uuid7(), key = "earlier:" + uuid7()
    private var specs: [String: UnitSpec] {
        let temp = UnitSpec(label: "°C", dimension: "temperature", normal: [-50, 150], hard: [-273, 500])
        return ["degC": temp, "degF": temp]
    }
    private var assigned: Record { ["id": job, "assigned_to": "tech", "status": "open", "version": 3] }
    private var linked: Record { assigned.adding(["asset_id": unit, "asset": ["id": unit]]) }
    private var summary: Record { ["id": visit, "job_id": job, "status": "active", "step_count": 1] }
    private var expected: Record { ["unit": "degF", "value": 68, "tolerance": 2] }
    private var session: Record {
        let card: Record = [
            "kind": "test", "title": "Supply", "instruction": "Check", "expected": expected,
            "citations": [["verified": true, "source": "page", "id": "page", "claim": "Supply"] as Record],
        ]
        let step: Record = [
            "for_seq": 1, "step_number": 1, "card": card,
            "validation": ["evidence_reviewed": true, "unverified_claims": false, "escalation": false],
        ]
        return summary.adding([
            "events": [
                ["kind": "symptom", "seq": 1, "id": "one"] as Record,
                ["kind": "step_card", "seq": 2, "id": "two", "payload": step] as Record,
            ]
        ])
    }
    private var reading: Record {
        [
            "cardSeq": 2, "text": "20.00", "unit": "degC", "expected": expected, "stepNumber": 1,
            "cardTitle": "Supply", "savedAt": "2026-01-02T10:30:00Z",
        ]
    }
    private var repair: Record {
        [
            "assetId": unit, "proposal": NSNull(), "after": NSNull(), "evidence": NSNull(),
            "form": [
                "symptom": "Noise", "root_cause": "Motor", "action": "Changed", "notes": "Keep  spaces",
                "service_result": "restored", "verification": "Running", "otherVerification": "No power",
                "parts": [["part_number": "X1", "description": "Seal", "quantity": "1."]],
                "unitRefrigerant": NSNull(),
                "refrigerant": [["refrigerant": "R32", "charged": "2.", "recovered": "0"]],
                "fault_codes": ["A1"], "pendingCode": " b2, E-",
            ] as Record,
        ]
    }
    @MainActor private func archive(_ work: Workspace, _ name: String, _ data: Record) throws {
        let raw = String(decoding: try JSONSerialization.data(withJSONObject: data), as: UTF8.self)
        try work.saveDraft(key, fields: ["name": name, "original": raw])
    }

    @MainActor func testRepairIsAnEditableCopyWithoutSubmissionOrReplacement() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        service.request = { [self] path, body in
            XCTAssertNil(body)
            XCTAssertEqual(path, "/jobs/" + job)
            return linked
        }
        try archive(work, "repair:job:" + job, repair)
        let copy = try XCTUnwrap(work.recovery(key))
        let target = try await work.recoverNote(copy, specs)
        XCTAssertEqual(target, Route(.repair, job, unit, 3))
        let restarted = try service.restore()
        XCTAssertTrue(restarted.queue.isEmpty)
        XCTAssertEqual(restarted.drafts.count, 2)
        let fields = restarted.drafts.obj(target.draft)
        XCTAssertEqual(fields.str("notes"), "Keep  spaces")
        XCTAssertEqual(fields.str("qty0"), "1.")
        XCTAssertEqual(fields.str("charged0"), "2.")
        XCTAssertEqual(fields.str("codes"), "A1")
        XCTAssertEqual(fields.str("pendingCode"), " b2, E-")
        XCTAssertTrue(RepairSections().open(.codes, try XCTUnwrap(fields as? [String: String])))
        XCTAssertEqual(fields.str("restored"), "Running")
        XCTAssertEqual(fields.str("unverified"), "No power")
        for name in ["id", "after", "confirmAfter", "accepted", "proposal"] { XCTAssertNil(fields[name]) }
        try work.saveDraft(target.draft, fields: ["notes": "Newer"])
        do {
            _ = try await work.recoverNote(copy, specs)
            XCTFail("Replaced a draft")
        } catch {}
        XCTAssertEqual(work.drafts.obj(target.draft).str("notes"), "Newer")
    }

    @MainActor func testChangedAssignmentUnitReopenedJobOrNewSessionCannotInheritJobNotes() async throws {
        for change: Record in [
            ["assigned_to": "other"], ["asset_id": uuid7()], ["fix_record_ids": [uuid7()]],
            ["session": summary], ["status": "closed"],
        ] {
            let service = ServiceStub()
            let work = try service.restore()
            service.request = { [self] _, _ in linked.adding(change) }
            try archive(work, "repair:job:" + job, repair)
            let copy = try XCTUnwrap(work.recovery(key))
            do {
                _ = try await work.recoverNote(copy, specs)
                XCTFail("Retargeted repair")
            } catch {}
            XCTAssertEqual(work.drafts.count, 1)
        }
    }

    @MainActor func testExactSessionAndCardOnlyNoAcceptanceOrReadingSubmission() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        service.request = { [self] path, _ in
            path == "/sessions/" + visit ? session : linked.adding(["session": summary])
        }
        try archive(work, "reading:2:" + visit, reading)
        let target = try await work.recoverNote(XCTUnwrap(work.recovery(key)), specs)
        XCTAssertEqual(target, Route(.reading, visit, job, 2))
        XCTAssertEqual(work.drafts.obj(target.draft).str("reading"), "20.00")
        XCTAssertEqual(work.drafts.obj(target.draft).str("unit"), "degC")
        try archive(work, "repair:session:" + visit, repair)
        let report = try await work.recoverNote(XCTUnwrap(work.recovery(key)), specs)
        XCTAssertEqual(report, Route(.repair, job, unit, 3))
        XCTAssertNil(work.drafts.obj(report.draft)["accepted"])
        XCTAssertTrue(work.queue.isEmpty)
    }

    @MainActor func testChangedStepSafetyHoldOrPendingCloseKeepsArchiveOnly() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        service.request = { [self] path, _ in
            path == "/sessions/" + visit ? session : linked.adding(["session": summary])
        }
        for change: Record in [["stepNumber": 2], ["unit": "A"], ["expected": expected.adding(["value": 70])]] {
            try archive(work, "reading:2:" + visit, reading.adding(change))
            if let copy = work.recovery(key) {
                do {
                    _ = try await work.recoverNote(copy, specs)
                    XCTFail("Changed step")
                } catch {}
            }
        }
        try archive(work, visit, reading)
        let copy = try XCTUnwrap(work.recovery(key))
        try work.enqueue([change(visit, "/sessions/" + visit + "/close", [:])])
        do {
            _ = try await work.recoverNote(copy, specs)
            XCTFail("Pending close")
        } catch {}
        try work.discard(visit)
        try work.enqueue([event(visit, "skip", ["reason": "unsafe"])])
        try work.discard(visit)
        do {
            _ = try await work.recoverNote(copy, specs)
            XCTFail("Safety hold")
        } catch {}
        XCTAssertEqual(work.drafts.count, 1)
    }

    @MainActor func testVerifiedSiteAndExactReviewedArchiveRequired() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let site = uuid7()
        service.request = { [self] path, _ in
            path == "/sites/" + site ? ["id": site, "name": "Current", "version": 2] : assigned
        }
        try archive(work, "site:" + job, ["kind": "existing", "name": "Prior", "id": site, "version": 1])
        let copy = try XCTUnwrap(work.recovery(key))
        let target = try await work.recoverNote(copy, specs)
        XCTAssertEqual(target, Route(.identify, job, "", 3))
        XCTAssertEqual(work.drafts.obj(target.draft).str("selectedSite"), "Current")
        try work.saveDraft(target.draft, fields: nil)
        try archive(work, "site:" + job, ["kind": "new", "name": "Different", "address": NSNull()])
        do {
            _ = try await work.recoverNote(copy, specs)
            XCTFail("Used stale confirmation")
        } catch {}
        let other = try service.restore("other")
        try other.saveDraft(key, fields: work.drafts.obj(key))
        let latest = try XCTUnwrap(work.recovery(key))
        service.request = { [self] _, _ in assigned.adding(["assigned_to": "other"]) }
        do {
            _ = try await other.recoverNote(latest, specs)
            XCTFail("Wrong owner")
        } catch {}
        XCTAssertEqual(other.drafts.count, 1)
    }

    @MainActor func testEvidenceIsRecheckedBeforeRestoringFollowUpAndServiceDecision() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let answer: Record = ["for_card_seq": 2, "quantity": ["value": 19, "unit": "degC"] as Record]
        let reading: Record = ["kind": "reading", "id": "three", "seq": 3, "payload": answer]
        var events = session.rows("events") + [reading]
        service.request = { [self] path, _ in
            path == "/sessions/" + visit ? session.adding(["events": events]) : linked.adding(["session": summary])
        }
        try archive(work, "repair:session:" + visit, repair.adding(["after": 21, "evidence": #"[2,19,"degC"]"#]))
        let copy = try XCTUnwrap(work.recovery(key))
        let target = try await work.recoverNote(copy, specs)
        let fields = work.drafts.obj(target.draft)
        XCTAssertEqual(fields.str("after"), "21")
        XCTAssertEqual(fields.str("result"), "restored")
        XCTAssertNil(fields["confirmAfter"])
        try work.saveDraft(target.draft, fields: nil)
        let replacement = answer.adding(["quantity": ["value": 20, "unit": "degC"] as Record])
        events.append([
            "kind": "correction", "id": "four", "seq": 4,
            "payload": ["corrects_seq": 3, "replacement": replacement] as Record,
        ])
        _ = try await work.recoverNote(copy, specs)
        let updated = work.drafts.obj(target.draft)
        XCTAssertNil(updated["after"])
        XCTAssertNil(updated["result"])
        XCTAssertEqual(updated.str("notes"), "Keep  spaces")
        XCTAssertEqual(updated.str("restored"), "Running")
    }

    @MainActor func testInvalidOrUnreviewedDataCannotOfferRecovery() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let form = repair.obj("form")
        for bad: Record in [
            ["proposal": 2], ["id": uuid7()], ["kind": "job"], ["fixCount": false],
            ["form": form.adding(["parts": [NSNull()]])], ["form": form.adding(["service_result": "unknown"])],
        ] {
            try archive(work, "repair:session:" + visit, repair.adding(bad))
            XCTAssertNil(work.recovery(key))
        }
        try archive(work, "reading:3:" + visit, reading)
        XCTAssertNil(work.recovery(key))
        try archive(work, "site:" + job, ["kind": "existing", "id": "../other", "name": "Site"])
        XCTAssertNil(work.recovery(key))
        try archive(work, "site:" + job, ["kind": "new", "name": "Depot", "address": NSNull()])
        let snapshot = try XCTUnwrap(work.recovery(key))
        service.request = { [self] _, _ in
            try await MainActor.run { try work.saveDraft(self.key, fields: nil) }
            return assigned
        }
        do {
            _ = try await work.recoverNote(snapshot, specs)
            XCTFail("Copied a discarded draft")
        } catch {}
        XCTAssertTrue(work.drafts.isEmpty)
        try archive(work, "site:" + job, ["kind": "new", "name": "Depot", "address": NSNull()])
        service.request = { [self] _, _ in assigned.adding(["version": 1]) }
        let route = try await work.recoverNote(XCTUnwrap(work.recovery(key)), specs)
        XCTAssertEqual(work.drafts.obj(route.draft).str("_jobSite"), job)
    }
}
