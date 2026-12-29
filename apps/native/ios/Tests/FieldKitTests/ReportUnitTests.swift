import XCTest

@testable import FieldKit

final class ReportUnitTests: XCTestCase {
    private let report: Record = ["id": "fix", "job_id": "job", "asset_id": "first", "version": 1]
    private let unit: Record = [
        "id": "first", "version": 1, "manufacturer_text": "North", "model_text": "Roof",
        "serial": "000-123456789-ABC",
    ]

    @MainActor func testOriginalUnitSurvivesJobChangeButNotRefusal() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store("/fix-records/fix", report)
        let job: Record = ["id": "job", "asset_id": "first", "asset": unit, "version": 1]
        try work.store("/jobs/job", job)
        try work.store(
            "/jobs/job", job.adding(["asset_id": "new", "asset": ["id": "new", "serial": "Other"], "version": 2]))
        api.request = { _, _ in
            XCTFail("Already have the original unit")
            return [:]
        }
        let found = try await work.reportUnit(report)
        XCTAssertEqual(found.str("serial"), unit.str("serial"))
        api.request = { _, _ in throw ServiceError("Denied", status: 403) }
        do {
            _ = try await work.get("/assets/first")
            XCTFail()
        } catch {}
        try work.store("/jobs/job", job.adding(["version": 3]))
        XCTAssertTrue(work.cachedReportUnit(report).isEmpty)
        let again = try api.restore()
        XCTAssertTrue(again.cachedReportUnit(report).isEmpty)
        XCTAssertFalse(try again.cached("/fix-records/fix").isEmpty)
    }

    @MainActor func testDirectReportReadsOnlyItsMissingUnitOnce() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store("/fix-records/fix", report)
        var paths: [String] = []
        api.request = { [unit] path, _ in
            paths.append(path)
            return unit.adding(["serial": NSNull()])
        }
        for _ in 0..<2 {
            let found = try await work.reportUnit(report)
            XCTAssertEqual(found.equipment, "North · Roof")
        }
        XCTAssertEqual(paths, ["/assets/first"])
        XCTAssertEqual(work.cachedReportUnit(report).id, "first")
        api.request = { _, _ in throw ServiceError("Removed", status: 410) }
        do {
            _ = try await work.get("/fix-records/fix")
            XCTFail()
        } catch {}
        XCTAssertTrue(work.cachedReportUnit(report).isEmpty)
        let other = try api.restore("other")
        try other.store("/assets/first", unit)
        XCTAssertTrue(other.cachedReportUnit(report).isEmpty)
    }

    @MainActor func testOfflineAndInvalidReportsNeverSelectAnotherUnit() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store("/fix-records/fix", report)
        try work.store("/assets/new", unit.adding(["id": "new"]))
        api.request = { _, _ in
            XCTFail("Unexpected unit lookup")
            return [:]
        }
        for change: Record in [
            ["saved": true], ["refused": true], ["version": 0], ["tenant_id": "other"], ["job_id": "other"],
            ["asset_id": "new"], ["asset_id": "../jobs/job"], ["asset_id": 42],
        ] {
            let found = try await work.reportUnit(report.adding(change))
            XCTAssertTrue(found.isEmpty)
        }
        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        _ = try await work.get("/fix-records/fix")
        api.request = { _, _ in
            XCTFail("No unit lookup offline")
            return [:]
        }
        let missing = try await work.reportUnit(report)
        XCTAssertTrue(missing.isEmpty)
        try work.store("/assets/first", unit)
        let original = try await work.reportUnit(report)
        XCTAssertEqual(original.id, "first")
    }

    @MainActor func testDelayedReadKeepsNewerReceiptWithSameUnitVersion() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store("/fix-records/fix", report)
        api.request = { [unit] _, _ in
            try work.store("/assets/first", unit.adding(["serial": "Later receipt"]))
            return unit
        }
        let found = try await work.reportUnit(report)
        XCTAssertEqual(found.str("serial"), "Later receipt")
    }

    @MainActor func testInvalidAndLateUnitRepliesAreNotSaved() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store("/fix-records/fix", report)
        for change: Record in [
            ["id": "other"], ["tenant_id": "other"], ["refused": true], ["serial": 42],
            ["site_id": "../jobs"], ["version": 0],
        ] {
            api.request = { [unit] _, _ in unit.adding(change) }
            let found = try await work.reportUnit(report)
            XCTAssertTrue(found.isEmpty)
            XCTAssertTrue(try work.cached("/assets/first").isEmpty)
        }
        api.request = { _, _ in throw CancellationError() }
        do {
            _ = try await work.reportUnit(report)
            XCTFail("Cancelled read")
        } catch is CancellationError {}
        api.request = { [unit] _, _ in
            try work.restore()
            return unit
        }
        do {
            _ = try await work.reportUnit(report)
            XCTFail("Expired read")
        } catch is CancellationError {}
        XCTAssertTrue(try work.cached("/assets/first").isEmpty)
        api.request = { _, _ in throw ServiceError("Removed", status: 404) }
        let missing = try await work.reportUnit(report)
        XCTAssertTrue(missing.isEmpty)
        api.request = { _, _ in
            XCTFail("Do not retry a refused unit through its report")
            return [:]
        }
        let refused = try await work.reportUnit(report)
        XCTAssertTrue(refused.isEmpty)
        api.request = { [unit] _, _ in unit }
        _ = try await work.get("/assets/first")
        XCTAssertEqual(work.cachedReportUnit(report).id, "first")
    }

    @MainActor func testReaderAndEditorShowOnlyTheConfirmedEquipment() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let model = FieldModel(workspace: work, specs: [:])
        let fix: Record = [
            "id": "repair", "job_id": "job", "asset_id": "actual", "version": 2, "current_for_job": true,
        ]
        let unit: Record = ["id": "actual", "model_text": "R-15", "serial": "2026-001", "version": 1]
        service.request = { path, _ in
            if path == "/fix-records/repair" { return fix }
            if path == "/assets/actual" { return unit }
            throw ServiceError("No longer accessible", status: 403)
        }
        try await model.open(Route(.report, "repair"))
        XCTAssertEqual(model.reportEquipment.id, "actual")
        XCTAssertEqual(model.reportEquipment.str("serial"), "2026-001")
        try await model.open(Route(.edit, "repair", "actual", 2))
        XCTAssertEqual(model.reportEquipment.id, "actual")
        try await model.open(Route(.profile))
        XCTAssertTrue(model.reportEquipment.isEmpty)
    }
}
