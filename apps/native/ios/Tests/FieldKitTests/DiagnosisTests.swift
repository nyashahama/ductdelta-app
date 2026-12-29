import XCTest

@testable import FieldKit

final class DiagnosisTests: XCTestCase {
    private let job: Record = [
        "id": "job", "assigned_to": "tech", "asset_id": "unit", "status": "open", "version": 1,
    ]
    private let request = diagnosisRequest("job", "unit", "Fan stopped", ["photo"], [:], audio: "audio")
    private var session: Record { ["id": request.id, "job_id": "job", "status": "active"] }

    @MainActor private func refused(_ work: Workspace) async throws {
        do {
            _ = try await work.beginDiagnosis(request)
            XCTFail("Accepted an unrelated diagnosis")
        } catch let failure as ServiceError { XCTAssertEqual(failure.status, 409) }
    }

    @MainActor func testOnlyAnExplicitAssignmentAllowsFieldWorkForAnyRole() async throws {
        for role in ["tech", "lead", "admin"] {
            let api = ServiceStub()
            let work = try api.restore(role: role)
            api.request = { _, _ in
                XCTFail("Sent before checking assignment")
                return [:]
            }
            for owner: Any in [NSNull(), "", "other"] {
                try work.store("/jobs/job", job.adding(["assigned_to": owner]))
                try await refused(work)
            }
            try work.checkJob(job, "job", "unit")
        }
    }

    @MainActor func testRecoveryChecksTheVisitBeforeReplacingTheSavedJob() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store("/jobs/job", job)
        let fresh = job.adding(["status": "in_progress", "version": 2, "session": session])
        for update: Record in [
            ["assigned_to": NSNull()], ["session": session.adding(["status": "abandoned"])],
            ["session": session.adding(["equipment_at_start": ["id": "other"]])],
        ] {
            api.request = { path, _ in
                if path == "/sessions" { throw URLError(.timedOut) }
                return fresh.adding(update)
            }
            try await refused(work)
            XCTAssertEqual(try work.cached("/jobs/job").int("version"), 1)
        }
        let comparison = session.adding(["id": "second", "status": "concluded"])
        api.request = { path, _ in
            if path == "/sessions" { throw URLError(.timedOut) }
            return fresh.adding(["session": comparison])
        }
        let result = try await work.beginDiagnosis(request)
        XCTAssertEqual(result, "second")
        XCTAssertTrue(try work.cached("/sessions/" + request.id).isEmpty)
    }

    @MainActor func testLateStartsCannotReplaceANewerVisitOrReviveAnEndedOne() async throws {
        for recover in [false, true] {
            for update: Record in [
                ["session": session.adding(["id": "newer"])],
                ["ended_diagnoses": [session]], ["assigned_to": "other"],
            ] {
                let api = ServiceStub()
                let work = try api.restore()
                try work.store("/jobs/job", job)
                let latest = job.adding(["version": 3]).adding(update)
                let fresh = job.adding(["version": 2, "session": session])
                api.request = { path, _ in
                    if recover && path == "/sessions" { throw URLError(.networkConnectionLost) }
                    try work.store("/jobs/job", latest)
                    return recover ? fresh : ["session": fresh.obj("session")]
                }
                try await refused(work)
                XCTAssertTrue(try work.cached("/sessions/" + request.id).isEmpty)
                XCTAssertEqual(try work.cached("/jobs/job").obj("session").id, latest.obj("session").id)
            }
        }
    }

    @MainActor func testNewStartRequiresTheSubmittedSymptomAndAttachmentsWhenReturned() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store("/jobs/job", job)
        let payload: Record = [
            "v": 1, "text": "Fan stopped", "source": "voice", "audio_key": "audio", "photo_keys": ["photo"],
        ]
        let issue: Record = [
            "id": "issue", "kind": "symptom", "seq": 1, "actor": "tech", "actor_user_id": "tech",
            "payload": payload,
        ]
        let visit = session
        for update: Record in [
            ["actor_user_id": "other"], ["kind": "note"], ["seq": 2],
            ["payload": payload.adding(["text": "Other"])],
            ["payload": payload.adding(["audio_key": "other"])], ["payload": payload.adding(["photo_keys": []])],
        ] {
            api.request = { _, _ in ["session": visit, "event": issue.adding(update)] }
            try await refused(work)
            XCTAssertTrue(try work.cached("/sessions/" + visit.id).isEmpty)
        }
        api.request = { _, _ in ["session": visit, "event": issue] }
        let result = try await work.beginDiagnosis(request)
        XCTAssertEqual(result, visit.id)
        XCTAssertEqual(try work.cached("/sessions/" + visit.id).rows("events").map(\.id), ["issue"])
    }
}
