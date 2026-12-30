import XCTest

@testable import FieldKit

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

extension LiveTests {
    @MainActor func manualReport(_ field: Workspace, _ asset: String) async throws {
        let photo = try XCTUnwrap(Data(base64Encoded: ProcessInfo.processInfo.environment["FIELD_PHOTO"] ?? ""))
        let plate = try await field.upload(photo, kind: "photo")
        let identified = try await field.request("/assets/identify", method: "POST", body: ["photo_key": plate])
        XCTAssertEqual(identified.obj("fields").obj("model").str("value"), "AR-48TC")
        func create(_ job: String, _ issue: String) async throws {
            try field.enqueue([change(job, "/jobs", ["id": job, "asset_id": asset, "reported_fault": issue])])
            try await field.sync()
            XCTAssertTrue(field.queue.isEmpty)
        }
        let job = uuid7()
        let id = uuid7()
        try await create(job, "Controller blank")
        let fix: Record = [
            "id": id, "root_cause": "Worn contact", "action": "Replaced contact",
            "accepted_brain_conclusion": false,
            "service_result": "unverified", "notes": "Verification: Office closed", "fault_codes": ["E3"],
            "refrigerant": [["refrigerant": "R-410A", "charged_lb": 1.25, "recovered_lb": 0] as Record],
            "parts_used": [["part_number": "CT", "quantity": 1] as Record],
        ]
        try field.enqueue([
            change(
                job, "/jobs/" + job + "/close",
                ["fix_record": fix, "expected_asset_id": asset, "expected_fix_count": 0])
        ])
        try await field.sync()
        XCTAssertTrue(field.queue.isEmpty, field.queue.first?.str("error") ?? "Missing close response")
        let path = "/fix-records/" + id
        let report = try await field.get(path)
        XCTAssertEqual(report.str("job_id"), job)
        XCTAssertTrue(report.str("fsm_summary").contains("Unable to verify"))
        let patch: Record = [
            "action": "Replaced and checked contact", "service_result": "restored",
            "notes": "Verification: Display working",
        ]
        try field.enqueue([editChange(report, patch)])
        try await field.sync()
        XCTAssertTrue(field.queue.isEmpty, field.queue.first?.str("error") ?? "Missing edit response")
        let latest = try await field.get(path)
        XCTAssertGreaterThan(latest.int("version"), report.int("version"))
        XCTAssertTrue(latest.str("fsm_summary").contains("Repaired and checked"))
        try field.enqueue([editChange(report, ["action": "Conflicting edit"])])
        try await field.sync()
        XCTAssertFalse(field.queue.first?.str("error").isEmpty ?? true)
        XCTAssertEqual(try field.cached(path).str("action"), patch.str("action"))
        try field.discard(id)
        try await directReportEdits(field, latest)

        let second = uuid7()
        let symptom = "Outdoor fan will not start. No cooling."
        try await create(second, symptom)
        let visit = try await field.beginDiagnosis(diagnosisRequest(second, asset, symptom, [], [:]))
        let screen = Route(.visit, visit, second)
        let order = try await field.get("/jobs/" + second)
        let log = try await field.get(screen.path)
        let tools = visitTools(screen, order, log, field.profile.obj("user").id, field.queue, field.epoch)
        let source = try XCTUnwrap(VisitCapture(tools, log))
        let scope = PhotoScope(epoch: field.epoch, route: screen, purpose: .visit(source))
        let picking = PhotoReview().begin(scope)
        let review = picking.complete(try XCTUnwrap(picking.token), scope, photo)
        let fields = ["note": "Synthetic display"]
        try field.saveDraft(screen.draft, fields: fields)
        let saved = try field.commitPhoto(review, screen, fields, caption: fields["note"])
        let eventID = try XCTUnwrap(saved.row).obj("body").id
        XCTAssertEqual(field.queue.first?.obj("body").id, eventID)
        try await field.sync()
        XCTAssertTrue(field.queue.isEmpty, field.queue.first?.str("error") ?? "Missing photo response")
        let events = try await field.get("/sessions/" + visit)
        XCTAssertEqual(
            events.rows("events").first { $0.id == eventID }?.obj("payload").str("caption"), "Synthetic display")
        let image = try await field.image("/v1/sessions/\(visit)/events/\(eventID)/photos/1")
        // The API strips metadata and re-encodes each referenced photo.
        XCTAssertTrue(image.starts(with: [0xff, 0xd8]))
        XCTAssertNotNil(image.range(of: Data([0xff, 0xc0, 0, 17, 8, 0, 64, 0, 80])))
        XCTAssertEqual(Array(image.suffix(2)), [0xff, 0xd9])
        let refreshed = try await field.image("/v1/sessions/\(visit)/events/\(eventID)/photos/1")
        XCTAssertEqual(refreshed, image)
        try await expiredPhotos(field, visit, photo)
    }

    @MainActor private func directReportEdits(_ field: Workspace, _ report: Record) async throws {
        let origin = field.origin
        let storage = TestStorage()
        let api = API(origin: origin, debug: true)
        let office = Workspace(origin: origin, api: api, storage: storage)
        let email = "dispatch@example.test"
        try await office.authenticate(email)
        let inbox = try XCTUnwrap(URL(string: origin + "/__e2e/code?email=dispatch%40example.test"))
        let (code, _) = try await URLSession.shared.data(from: inbox)
        try await office.authenticate(email, code: String(decoding: code, as: UTF8.self))

        func stage(_ client: Workspace, _ source: Record, _ changes: Record) throws -> StagedEdit {
            let route = Route(.edit, source.id, source.str("asset_id"), source.int("version"))
            let fields = reportEditFields(source.adding(changes))
            let patch = source.filter {
                ["action", "root_cause", "notes", "service_result", "parts_used", "refrigerant", "fault_codes"]
                    .contains($0.key)
            }
            return try client.stageEdit(route, source, fields, patch.adding(changes))
        }
        // Dispatch opened the same version and still has the original action.
        let action = "Replaced contact and tested display twice"
        let cause = "Worn controller contact"
        let first = try stage(field, report, ["action": action])
        let route = first.route
        let original = try await office.get(route.path)
        let stale = try stage(office, original, ["root_cause": cause])
        XCTAssertEqual(stale.route, route)
        let saved = try await field.sendEdit(first)
        XCTAssertTrue(saved.accepted, saved.reason)
        XCTAssertEqual(saved.current.int("version"), route.version + 1)
        XCTAssertEqual(try field.cached(route.path).str("action"), action)
        XCTAssertNil(field.drafts[route.draft])
        XCTAssertTrue(field.queue.isEmpty)

        // Check the real precondition response, then restart before handling it.
        do {
            try await office.request(
                route.path, method: "PATCH", body: stale.row.obj("body"), key: stale.key, version: route.version)
            XCTFail("A stale report overwrote the technician's edit")
        } catch let failure as ServiceError {
            XCTAssertEqual(failure.status, 412)
            XCTAssertEqual(failure.code, "version_mismatch")
            XCTAssertEqual(failure.current.id, report.id)
            XCTAssertEqual(failure.current.int("version"), route.version + 1)
            XCTAssertEqual(failure.current.str("action"), action)
        }
        let restored = Workspace(origin: origin, api: api, storage: storage)
        try restored.restore()
        let draft = restored.drafts.obj(route.draft)
        XCTAssertEqual(draft.str("root_cause"), cause)
        XCTAssertEqual(draft.str("action"), report.str("action"))
        let retry = try stage(restored, original, ["root_cause": draft.str("root_cause")])
        XCTAssertEqual(retry.key, stale.key)
        let conflict = try await restored.sendEdit(retry)
        XCTAssertFalse(conflict.accepted)
        XCTAssertFalse(conflict.reason.isEmpty)
        XCTAssertEqual(conflict.current.int("version"), route.version + 1)
        XCTAssertEqual(conflict.current.str("action"), action)
        XCTAssertEqual(restored.drafts.obj(route.draft).str("root_cause"), cause)
        XCTAssertTrue(restored.queue.isEmpty)

        // Reapply just the reviewed correction to a fresh copy of the report.
        let latest = try await restored.get(route.path)
        XCTAssertEqual(latest.str("root_cause"), report.str("root_cause"))
        let reviewed = try stage(restored, latest, ["root_cause": draft.str("root_cause")])
        XCTAssertNotEqual(reviewed.key, stale.key)
        let updated = try await restored.sendEdit(reviewed)
        XCTAssertTrue(updated.accepted, updated.reason)
        XCTAssertNil(restored.drafts[reviewed.route.draft])
        let confirmed = try await field.get(route.path, save: false)
        XCTAssertEqual(confirmed.int("version"), route.version + 2)
        XCTAssertEqual(confirmed.str("action"), action)
        XCTAssertEqual(confirmed.str("root_cause"), cause)
        XCTAssertEqual(confirmedResult(confirmed), "restored")
    }
}
