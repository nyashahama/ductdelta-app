import Foundation

// Bind a refusal to the mutation and its exact attachment field. An expired
// upload loses only the remote key. A refused transition keeps that key.
enum CaptureTarget {
    case plate, visit, step, audio

    init?(_ row: Record) {
        let body = row.obj("body")
        let group = row.str("resource_id")
        let kind = row.str("blob")
        guard validEditID(row.id), validEditID(group), validEditID(body.id),
            row.str("method") == "POST"
        else { return nil }
        if row.str("path") == "/v1/assets" {
            guard kind == "photo", body["kind"] == nil, body["payload"] == nil else { return nil }
            self = .plate
            return
        }
        let payload = body.obj("payload")
        guard row.str("path") == "/v1/sessions/" + group + "/events", body.str("kind") == kind,
            ["photo", "audio"].contains(kind), payload.int("v") == 1, body["nameplate_photo_key"] == nil,
            payload["for_card_seq"] == nil || payload.int("for_card_seq") > 0
        else { return nil }
        self = kind == "audio" ? .audio : payload.int("for_card_seq") > 0 ? .step : .visit
    }
}

func captureStamp(_ row: Record) -> String? {
    let value = wireMutation(row).adding(["blob": row.str("blob"), "status": row.int("status")])
    return (try? JSONSerialization.data(withJSONObject: value, options: .sortedKeys)).map(localStamp)
}

func refusedCapture(_ row: Record, _ problem: Record, restored: Bool = false) -> Record? {
    let status = row.int("status")
    let key = captureKey(row)
    guard let target = CaptureTarget(row), problem["status"] == nil || problem.int("status") == status,
        !key.hasPrefix("local://")
    else { return nil }
    var next = row
    if status == 404, problem.str("code") == "upload_not_found", restored ? key.isEmpty : !key.trimmed.isEmpty {
        next = replacingCaptureKey(row, nil)
        next["error"] = target == .audio ? "This recording’s upload expired." : "This photo’s upload expired."
    } else if status == 409, problem.str("code") == "invalid_transition", !key.trimmed.isEmpty,
        target == .step || target == .visit
    {
        next["error"] =
            target == .step
            ? "The step changed. This photo can’t be moved to another step."
            : "The visit changed before this photo was accepted."
    } else {
        return nil
    }
    guard let stamp = captureStamp(next) else { return nil }
    next["capture_issue"] = stamp
    return next
}
