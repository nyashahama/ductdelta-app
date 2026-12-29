import XCTest

@testable import FieldKit

final class EditAccessTests: XCTestCase {
    private let origin = "https://field.example.test"
    private let now = timestamp("2026-11-06T08:00:00Z")!
    private let route = Route(.edit, "fix", "unit", 2)
    private let report: Record = [
        "id": "fix", "version": 2, "asset_id": "unit", "job_id": "job", "confirmed_by": "tech",
        "current_for_job": true, "editable_until": "2026-11-06T10:00:00.123456+02:00",
    ]
    private var profile: Record {
        [
            "origin": origin, "token": "test", "expires_at": "2026-12-01T00:00:00Z", "tenant": ["id": "team"],
            "user": ["id": "tech", "role": "tech", "active": true] as Record,
        ]
    }

    func testOnlyConfirmerUntilReviewOrExclusiveDeadline() {
        let end = now.addingTimeInterval(0.123456)
        let allowed = reportEditAccess(report, route, origin, profile, now: end.addingTimeInterval(-0.000001))
        XCTAssertTrue(allowed.allowed)
        XCTAssertEqual(allowed.deadline, end)
        XCTAssertNil(allowed.reason)
        XCTAssertTrue(
            reportEditAccess(report, route, origin, profile, now: end).reason?.contains("24-hour") == true)
        for change: Record in [
            ["reviewed_at": "2026-11-06T07:59:00Z"], ["reviewed_at": false], ["reviewed_at": ""],
            ["reviewed_by": "lead"], ["confirmed_by": "other", "assigned_to": "tech"],
        ] {
            XCTAssertFalse(reportEditAccess(report.adding(change), route, origin, profile, now: now).allowed)
        }
        let earlier = report.adding([
            "current_for_job": false, "assigned_to": "other", "reviewed_at": NSNull(), "reviewed_by": NSNull(),
        ])
        XCTAssertTrue(reportEditAccess(earlier, Route(.report, "fix", "job"), origin, profile, now: now).allowed)
    }

    func testLeadAndAdminCanEditReviewedAndOlderReportsWithinTenant() {
        let old = report.adding([
            "current_for_job": false, "reviewed_at": "2026-10-01T00:00:00Z",
            "editable_until": "2026-10-02T00:00:00Z", "confirmed_by": "other",
        ])
        for role in ["lead", "admin"] {
            let actor = profile.adding(["user": profile.obj("user").adding(["role": role])])
            XCTAssertTrue(reportEditAccess(old, route, origin, actor, now: now).allowed)
            for change: Record in [
                ["tenant_id": "another"], ["saved": true], ["pending": true], ["refused": true],
                ["id": "other"], ["job_id": "../job"], ["session_id": false], ["asset_id": "new"], ["version": 3],
            ] {
                XCTAssertFalse(reportEditAccess(old.adding(change), route, origin, actor, now: now).allowed)
            }
        }
    }

    func testRequiresLiveAuthenticatedMatchingReport() {
        for change: Record in [["role": "owner"], ["active": false], ["id": ""], ["tenant_id": "other"]] {
            let actor = profile.adding(["user": profile.obj("user").adding(change)])
            XCTAssertFalse(reportEditAccess(report, route, origin, actor, now: now).allowed)
        }
        for change: Record in [
            ["token": " "], ["origin": "elsewhere"], ["tenant": ["id": ""]],
            ["expires_at": "2026-11-06T08:00:00Z"], ["expires_at": "2099-02-30T00:00:00Z"],
        ] {
            XCTAssertFalse(reportEditAccess(report, route, origin, profile.adding(change), now: now).allowed)
        }
        XCTAssertFalse(reportEditAccess(report, route, origin, profile, offline: true, now: now).allowed)
        XCTAssertFalse(reportEditAccess(report, route, origin, profile, updateRequired: true, now: now).allowed)
        for path in [Route(.job, "fix"), Route(.report, "fix", "different"), Route(.edit, "fix")] {
            XCTAssertFalse(reportEditAccess(report, path, origin, profile, now: now).allowed)
        }
    }

    func testMalformedDeadlineNeverExtendsWindow() {
        for value in [
            "", "2027-02-29T00:00:00Z", "2027-12-01T24:00:00Z", "2027-12-01T23:59:60Z",
            "2027-12-01T00:00:00", "2027-12-01T00:00:00+01:60", "2027-12-01T00:00:00Zextra",
        ] {
            XCTAssertFalse(
                reportEditAccess(report.adding(["editable_until": value]), route, origin, profile, now: now)
                    .allowed, value)
        }
    }
}
