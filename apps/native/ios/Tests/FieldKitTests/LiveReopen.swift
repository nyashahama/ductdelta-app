import XCTest

@testable import FieldKit

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

extension LiveTests {
    @MainActor func reopenJob(_ tech: Workspace, _ asset: String) async throws {
        let origin = tech.origin
        let dispatch = Workspace(origin: origin, api: API(origin: origin, debug: true), storage: TestStorage())
        let email = "dispatch@example.test"
        try await dispatch.authenticate(email)
        let inbox = try XCTUnwrap(URL(string: origin + "/__e2e/code?email=dispatch%40example.test"))
        let (code, _) = try await URLSession.shared.data(from: inbox)
        try await dispatch.authenticate(email, code: String(decoding: code, as: UTF8.self))

        let job = uuid7()
        let path = "/jobs/" + job
        let owner = tech.profile.obj("user").id
        try await dispatch.request(
            "/jobs", method: "POST",
            body: [
                "id": job, "assigned_to": owner, "asset_id": asset, "reported_fault": "Weak airflow",
            ])
        let initial = try await tech.get(path)
        XCTAssertTrue(assignedWork(initial, owner))
        func close(_ visit: Record, _ id: String, _ cause: String, _ action: String) -> Record {
            let fix: Record = [
                "id": id, "root_cause": cause, "action": action, "accepted_brain_conclusion": false,
                "service_result": "restored", "notes": "Verification: Airflow restored",
                "parts_used": [Record](), "refrigerant": [Record](), "fault_codes": [String](),
            ]
            return change(
                job, path + "/close",
                [
                    "fix_record": fix, "expected_asset_id": visit.str("asset_id"),
                    "expected_fix_count": visit.strings("fix_record_ids").count,
                ])
        }
        let first = uuid7()
        let report = "/fix-records/" + first
        let accepted = close(initial, first, "Dirty filter", "Replaced filter")
        let stale = close(initial, uuid7(), "Blocked inlet", "Cleared inlet")
        // The server commits the first repair before the phone records its receipt.
        try tech.enqueue([accepted])
        let applied = try await tech.request("/sync", method: "POST", body: ["mutations": [wireMutation(accepted)]])
        XCTAssertEqual(applied.rows("results").first?.obj("body").id, first)
        let closed = try await dispatch.get(path)
        XCTAssertEqual(closed.str("status"), "closed")
        let original = try await tech.get(report)
        XCTAssertTrue(original.flag("current_for_job"))

        let reason: Record = ["reason": "Weak airflow returned", "reopen_kind": "same_fault"]
        let version = closed.int("version")
        let key = uuid7()
        do {
            try await tech.request(path + "/reopen", method: "POST", body: reason, key: uuid7(), version: version)
            XCTFail("A technician reopened a closed job")
        } catch let issue as ServiceError { XCTAssertEqual(issue.status, 403) }
        let reopened = try await dispatch.request(
            path + "/reopen", method: "POST", body: reason, key: key, version: version)
        let replay = try await dispatch.request(
            path + "/reopen", method: "POST", body: reason, key: key, version: version)
        XCTAssertEqual(reopened.int("version"), version + 1)
        XCTAssertEqual(replay.int("version"), reopened.int("version"))
        // A return visit keeps the original assignment once a repair exists.
        try dispatch.enqueue([
            change(
                job, path, ["assigned_to": dispatch.profile.obj("user").id],
                method: "PATCH", version: reopened.int("version"))
        ])
        try await dispatch.sync()
        XCTAssertEqual(dispatch.queue.first?.int("status"), 409)
        let day = try await tech.get(dayPath)
        let current = try XCTUnwrap(day.rows("items").first { $0.id == job })
        XCTAssertTrue(assignedWork(current, owner))
        XCTAssertEqual(current.str("status"), "in_progress")
        XCTAssertEqual(current.str("asset_id"), asset)
        XCTAssertEqual(current.strings("fix_record_ids"), [first])
        // Day knows the job reopened before the report endpoint is read again.
        let old = try XCTUnwrap(tech.handoffSource(original, Route(.report, first, job), ReportHandoff(original)))
        XCTAssertNil(ReportHandoff(old).text(customer: true, offline: false))
        XCTAssertNotNil(ReportHandoff(old).text(customer: false, offline: true))

        // The exact replay clears the outbox without closing the return visit locally.
        try await tech.sync()
        XCTAssertTrue(tech.queue.isEmpty)
        XCTAssertEqual(try tech.cached(path).str("status"), "in_progress")
        let filter = tech.jobLookup("", "me", 0, history: true)
        let past = try await tech.lookupJobs(filter) { _ in }
        XCTAssertFalse(past.rows("items").contains { $0.id == job })
        let previous = try await tech.get(report)
        XCTAssertEqual(previous.bool("current_for_job"), false)
        XCTAssertEqual(previous.str("outcome"), "callback")
        XCTAssertEqual(previous.str("outcome_source"), "lead")

        try tech.enqueue([stale])
        try await tech.sync()
        let refused = try XCTUnwrap(tech.queue.first)
        XCTAssertEqual(refused.id, stale.id)
        XCTAssertEqual(refused.int("status"), 409)
        let review = try XCTUnwrap(conflictReview(refused))
        XCTAssertTrue(review.text.contains("Cleared inlet"))
        XCTAssertFalse(review.text.contains("Replaced filter"))
        let comparison = try XCTUnwrap(tech.repairComparison(refused))
        XCTAssertEqual(comparison.action, "Replaced filter")
        XCTAssertEqual(comparison.cause, "Dirty filter")
        XCTAssertEqual(comparison.confirmed, original.str("confirmed_at"))
        XCTAssertTrue(comparison.reopened)
        XCTAssertFalse(jobView(current, tech.queue).flag("pending"))
        XCTAssertFalse(review.canRecover)
        try tech.retry(refused.id)
        XCTAssertEqual(tech.queue.map { $0.id }, [stale.id])
        XCTAssertTrue(sendable(tech.queue).isEmpty)
        let unchanged = try await tech.get(path, save: false)
        XCTAssertEqual(unchanged.int("version"), reopened.int("version"))
        XCTAssertEqual(unchanged.strings("fix_record_ids"), [first])
        try tech.discardReport(refused.id, epoch: tech.epoch)

        let second = uuid7()
        try tech.enqueue([close(unchanged, second, "Sticking damper", "Replaced damper")])
        try await tech.sync()
        XCTAssertTrue(tech.queue.isEmpty, tech.queue.first?.str("error") ?? "Missing return visit receipt")
        let history = try await tech.lookupJobs(filter) { _ in }
        let visits = history.rows("items").filter { $0.id == job }
        XCTAssertEqual(visits.count, 1)
        XCTAssertEqual(visits.first?.str("fix_record_id"), second)
        XCTAssertEqual(visits.first?.strings("fix_record_ids"), [second, first])
        let closedRow = try XCTUnwrap(visits.first)
        XCTAssertEqual(tech.historyTarget(closedRow, saved: false), Route(.report, second, job))
        let latest = try await tech.get("/fix-records/" + second)
        XCTAssertEqual(tech.historyTarget(closedRow, saved: true), Route(.report, second, job))
        XCTAssertTrue(latest.flag("current_for_job"))
        XCTAssertEqual(latest.str("job_id"), job)
        let earlier = try await tech.get(report)
        XCTAssertEqual(earlier.bool("current_for_job"), false)
        XCTAssertEqual(earlier.str("action"), "Replaced filter")
    }
}
