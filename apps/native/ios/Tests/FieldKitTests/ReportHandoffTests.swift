import XCTest

@testable import FieldKit

final class ReportHandoffTests: XCTestCase {
    private let report: Record = [
        "id": "fix", "job_id": "job", "asset_id": "unit", "version": 2, "current_for_job": true,
        "action": "Replaced filter", "fsm_summary": "Office notes",
    ]

    func testClipboardFeedbackBelongsToOneSection() {
        for target in [CopyTarget.office, .customer, .followUp] {
            for copied in [false, true] {
                let result = CopyFeedback(target: target, copied: copied)
                XCTAssertEqual(result.announcement, result.message(for: target))
                if copied {
                    XCTAssertEqual(
                        result.announcement, target == .office ? ReportStrings.copied : OfficeStrings.customerCopied
                    )
                }
                for section in [CopyTarget.office, .customer, .followUp] {
                    XCTAssertEqual(result.message(for: section) != nil, target == section)
                    XCTAssertEqual(result.allowsSelection(in: section), target == section && !copied)
                }
            }
        }
    }

    func testCustomerTextNeverUsesTheOfficeSummaryOrPrivateChecks() {
        let updated = report.adding([
            "service_result": "restored", "notes": "Verification: Test passed\nPrivate observation",
            "fsm_summary": "Service at visit: Repaired and checked\nNotes: Office only",
        ])
        let handoff = ReportHandoff(updated)
        XCTAssertEqual(
            handoff.text(customer: true, offline: false),
            "Work performed: Replaced filter\nService was working when we checked it during this visit.")
        XCTAssertEqual(handoff.text(customer: false, offline: false), updated.str("fsm_summary"))
    }

    func testCustomerRequiresOnlineAndExplicitlyCurrentReport() {
        XCTAssertNotNil(ReportHandoff(report).text(customer: true, offline: false))
        XCTAssertNil(ReportHandoff(report).text(customer: true, offline: true))
        for value in [false, "true", 1, NSNull()] as [Any] {
            let earlier = ReportHandoff(report.adding(["current_for_job": value]))
            XCTAssertNil(earlier.text(customer: true, offline: false))
            XCTAssertEqual(earlier.text(customer: false, offline: true), "Office notes")
        }
        var unknown = report
        unknown.removeValue(forKey: "current_for_job")
        XCTAssertNil(ReportHandoff(unknown).text(customer: true, offline: false))
        XCTAssertNotEqual(ReportHandoff(unknown), ReportHandoff(report.adding(["current_for_job": false])))
    }

    func testUnverifiedLegacySummaryDropsOnlyTheRestorationLine() {
        let summary = "Action taken: Inspected fan\nService at visit: Repaired and checked\nNotes: Power off"
        let legacy = report.adding(["fsm_summary": summary, "service_result": "restored"])
        XCTAssertEqual(ReportHandoff(legacy).office, "Action taken: Inspected fan\nNotes: Power off")
        XCTAssertEqual(ReportHandoff(legacy.adding(["notes": "Verification: Fan started"])).office, summary)
    }

    @MainActor func testReopenWithdrawsCustomerUpdateButKeepsOfficeCopy() async throws {
        let service = ServiceStub()
        let model = FieldModel(workspace: try service.restore(), specs: [:])
        service.request = { [report] _, _ in report }
        try await model.open(Route(.report, "fix"))
        service.request = { [report] _, _ in report.adding(["current_for_job": false]) }
        var copied = [String]()
        for customer in [true, true, false] {
            model.copyReport(customer: customer) {
                copied.append($0)
                return true
            }
            while model.busy { await Task.yield() }
        }
        XCTAssertEqual(copied, ["Office notes"])
        XCTAssertEqual(model.record.bool("current_for_job"), false)
        XCTAssertEqual(try model.workspace.cached(model.route.path).bool("current_for_job"), false)
    }

    @MainActor func testBothMessagesRequireReviewAndRefusalClearsTheReport() async throws {
        let service = ServiceStub()
        let model = FieldModel(workspace: try service.restore(), specs: [:])
        var fresh = report
        service.request = { _, _ in fresh }
        try await model.open(Route(.report, "fix"))
        var copied = [String]()
        @MainActor func copy(_ customer: Bool) async {
            model.copyReport(customer: customer) {
                copied.append($0)
                return true
            }
            while model.busy { await Task.yield() }
        }
        fresh["fsm_summary"] = "New office notes"
        await copy(true)
        XCTAssertTrue(copied.isEmpty)
        XCTAssertEqual(model.record.str("fsm_summary"), "New office notes")
        fresh["action"] = "Cleaned filter"
        await copy(false)
        XCTAssertTrue(copied.isEmpty)
        await copy(false)
        XCTAssertEqual(copied, ["New office notes"])
        service.request = { _, _ in throw ServiceError("Gone", status: 410) }
        model.results = ["id": "visit"]
        await copy(true)
        XCTAssertEqual(copied, ["New office notes"])
        XCTAssertTrue(model.record.isEmpty && model.results.isEmpty)
        XCTAssertTrue(try model.workspace.cached(model.route.path).isEmpty)
    }

    @MainActor func testStaleCheckCannotCopyOrOverwriteANewerReceipt() async throws {
        let service = ServiceStub()
        let model = FieldModel(workspace: try service.restore(), specs: [:])
        service.request = { [report] _, _ in report }
        try await model.open(Route(.report, "fix"))
        let replacement = report.adding(["version": 3, "action": "Cleaned filter"])
        try model.workspace.store(model.route.path, replacement)
        model.copyReport(customer: true) { _ in
            XCTFail("Stale clipboard write")
            return false
        }
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.record.int("version"), 3)
        XCTAssertEqual(try model.workspace.cached(model.route.path).int("version"), 3)
        for change: Record in [["asset_id": "other"], ["job_id": "other"], ["id": "other"], ["version": 2]] {
            service.request = { _, _ in replacement.adding(change) }
            model.copyReport(customer: false) { _ in
                XCTFail("Unverified clipboard write")
                return false
            }
            while model.busy { await Task.yield() }
            XCTAssertFalse(model.error.isEmpty)
            XCTAssertEqual(ReportHandoff(model.record), ReportHandoff(replacement))
        }
    }

    @MainActor func testCopyNeverPublishesAnUnreadableOrRelinkedResponse() async throws {
        for change: Record in [
            ["tenant_id": "other"], ["refused": true], ["session_id": "other"],
            ["confirmed_by": "other"], ["saved": true], ["pending": true],
        ] {
            let service = ServiceStub()
            let work = try service.restore()
            let model = FieldModel(workspace: work, specs: [:])
            service.request = { [report] _, _ in report }
            try await model.open(Route(.report, "fix"))
            service.request = { [report] _, _ in report.adding(change) }
            model.copyReport(customer: true) { _ in
                XCTFail("Copied after a change to \(change.keys)")
                return true
            }
            while model.busy { await Task.yield() }
            let cached = try work.cached(model.route.path)
            for key in change.keys {
                XCTAssertNil(cached[key], "Installed unverified \(key) in the saved copy")
                XCTAssertNil(model.record[key], "Displayed unverified \(key)")
            }
            XCTAssertNil(model.copyResult)
            XCTAssertFalse(model.error.isEmpty)
        }
    }

    @MainActor func testOfflineOfficeCopyComparesTheSavedRevisionAndRequiresReview() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let model = FieldModel(workspace: work, specs: [:])
        let screen = Route(.report, "fix")
        try work.store(screen.path, report)
        try await model.open(screen)
        XCTAssertTrue(work.offline)
        try work.store(screen.path, report.adding(["version": 3, "fsm_summary": "Updated notes"]))
        var copied = [String]()
        @MainActor func copy() async {
            model.copyReport(customer: false) {
                copied.append($0)
                return true
            }
            while model.busy { await Task.yield() }
        }
        await copy()
        XCTAssertTrue(copied.isEmpty)
        XCTAssertEqual(model.record.int("version"), 3)
        XCTAssertTrue(model.record.flag("saved"))
        XCTAssertEqual(model.notice, OfficeStrings.savedChanged)
        await copy()
        XCTAssertEqual(copied, ["Updated notes"])
    }

    func testSavedFallbackCannotPresentAConfirmedCustomerUpdate() {
        for state in ["saved", "pending", "refused"] {
            let handoff = ReportHandoff(report.adding([state: true]))
            XCTAssertNil(handoff.text(customer: true, offline: false), state)
        }
    }

    @MainActor func testOfficeCopyCannotPromoteAnEarlierVisit() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let model = FieldModel(workspace: work, specs: [:])
        try work.store(
            "/jobs/job",
            [
                "id": "job", "assigned_to": "tech", "asset_id": "unit", "version": 3,
                "status": "open", "fix_record_id": "fix",
            ])
        // The stored report still says current while the job shows it was reopened.
        service.request = { [report] _, _ in report }
        try await model.open(Route(.report, "fix", "job"))
        XCTAssertEqual(model.record.bool("current_for_job"), false)
        var copied = [String]()
        model.copyReport(customer: false) {
            copied.append($0)
            return true
        }
        while model.busy { await Task.yield() }
        XCTAssertEqual(copied, ["Office notes"])
        XCTAssertEqual(model.record.bool("current_for_job"), false)
        XCTAssertNil(ReportHandoff(model.record).text(customer: true, offline: false))
    }

    @MainActor func testRevokedOfflineReportCannotBeCopiedOrSelected() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let model = FieldModel(workspace: work, specs: [:])
        service.request = { [report] _, _ in report }
        try await model.open(Route(.report, "fix"))
        model.copyResult = CopyFeedback(target: .office, copied: false)
        service.request = { _, _ in throw ServiceError("Gone", status: 410) }
        _ = try? await work.get(model.route.path)
        service.request = { _, _ in throw URLError(.notConnectedToInternet) }
        _ = try? await work.get("/me", save: false)
        XCTAssertTrue(work.offline)
        model.copyReport(customer: false) { _ in
            XCTFail("Copied a withdrawn report")
            return false
        }
        while model.busy { await Task.yield() }
        XCTAssertTrue(model.record.isEmpty && model.results.isEmpty && model.reportEquipment.isEmpty)
        XCTAssertNil(model.copyResult)
        XCTAssertEqual(model.error, OfficeStrings.verifyFailed)
    }
}
