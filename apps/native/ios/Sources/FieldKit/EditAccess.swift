import Foundation

struct EditAccess: Equatable {
    let reason: String?
    let deadline: Date?
    var allowed: Bool { reason == nil }

    fileprivate init(_ reason: String? = nil, deadline: Date? = nil) {
        self.reason = reason
        self.deadline = deadline
    }
}

// A permissive parser can normalize invalid dates or ignore a suffix. Verify
// the calendar fields and preserve the server's fractional seconds separately.
func reportTime(_ value: String) -> Date? {
    let format =
        #/([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})(?:\.([0-9]{1,9}))?(Z|[+-](?:(?:0[0-9]|1[0-7]):[0-5][0-9]|18:00))/#
    guard let match = value.wholeMatch(of: format) else { return nil }
    let clock = String(match.1)
    let formatter = ISO8601DateFormatter()
    guard let local = formatter.date(from: clock + "Z"), formatter.string(from: local) == clock + "Z",
        let base = formatter.date(from: clock + String(match.3))
    else { return nil }
    return base.addingTimeInterval(match.2.flatMap { Double("0." + String($0)) } ?? 0)
}

func validEditID(_ id: String) -> Bool {
    validReportSession(id) && id != "00000000-0000-0000-0000-000000000000"
}

func reportEditAccess(
    _ report: Record, _ route: Route, _ origin: String, _ profile: Record,
    offline: Bool = false, updateRequired: Bool = false, now: Date = Date()
) -> EditAccess {
    if updateRequired { return EditAccess(AccountStrings.update) }
    let user = profile.obj("user")
    let tenant = profile.obj("tenant").id
    guard !origin.trimmed.isEmpty, profile.str("origin") == origin, profileScope(origin, profile) != nil,
        validEditID(user.id), validEditID(tenant), !profile.str("token").trimmed.isEmpty,
        let expiry = reportTime(profile.str("expires_at")), expiry > now
    else {
        return EditAccess(ReportStrings.signIn)
    }
    guard [profile, user, report].allSatisfy({ $0["tenant_id"] == nil || $0.str("tenant_id") == tenant }),
        report["refused"] == nil || report.bool("refused") == false
    else {
        return EditAccess(ReportStrings.access)
    }
    let job = report.str("job_id")
    let unit = report.str("asset_id")
    let version = report.int("version")
    let reading = route.page == .report && (route.context.isEmpty || route.context == job)
    let editing = route.page == .edit && route.context == unit && route.version == version
    guard reading || editing, route.id == report.id, (1...Int(Int32.max)).contains(version),
        [report.id, job, unit, report.str("confirmed_by")].allSatisfy(validEditID),
        report["session_id"] == nil || report["session_id"] is NSNull || validEditID(report.str("session_id"))
    else {
        return EditAccess(ReportStrings.latest)
    }
    guard !offline, ["saved", "pending"].allSatisfy({ report[$0] == nil || report.bool($0) == false }) else {
        return EditAccess(ReportStrings.reconnect)
    }

    // PATCH follows the original confirmer even after reopening or reassignment.
    // A job link or customer copy has separate access rules.
    if ["lead", "admin"].contains(user.str("role")) { return EditAccess() }
    guard report.str("confirmed_by") == user.id else {
        return EditAccess(ReportStrings.notYours)
    }
    guard ["reviewed_at", "reviewed_by"].allSatisfy({ report[$0] == nil || report[$0] is NSNull }) else {
        return EditAccess(ReportStrings.leadReviewed)
    }
    guard let end = reportTime(report.str("editable_until")) else {
        return EditAccess(ReportStrings.deadline)
    }
    guard now < end else {
        return EditAccess(ReportStrings.expired)
    }
    return EditAccess(deadline: end)
}

extension Workspace {
    func editAccess(_ report: Record, _ route: Route, now: Date = Date()) -> EditAccess {
        reportEditAccess(report, route, origin, profile, offline: offline, updateRequired: updateRequired, now: now)
    }
}
