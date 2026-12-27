import Foundation

// Only a server-scoped owner written by the earlier client is eligible. A
// matching email, a cached profile or the last phone user is never sufficient.
func earlierOwner(_ origin: String, _ user: String) -> String {
    let encoded = origin.replacingOccurrences(of: ":", with: "%3A").replacingOccurrences(of: "/", with: "%2F")
    return "#" + encoded + "#" + user
}

struct EarlierFile {
    let name: String
    let size: Int

    init(_ row: Record, _ change: Record) throws {
        let uri = row.str("local_uri")
        let filename = (uri as NSString).lastPathComponent
        let folder = String(uri.dropLast(filename.count))
        let absolute =
            folder.hasPrefix("file:///")
            && (folder.hasSuffix("/Documents/pending/") || folder.hasSuffix("/files/pending/"))
        let photo = row.str("kind") == "photo"
        let label = change.str("path") == "/v1/assets"
        let ref = row.str("local_ref")
        guard folder == "pending/" || absolute, filename.count == 40,
            UUID(uuidString: String(filename.prefix(36))) != nil,
            filename.lowercased().hasSuffix(photo ? ".jpg" : ".m4a"), let bytes = Int(row.str("bytes")),
            (1...((photo ? 15 : 20) << 20)).contains(bytes),
            row.str("content_type") == (photo ? "image/jpeg" : "audio/mp4"), photo || row.str("kind") == "audio",
            label
                ? photo
                : (change.str("path").hasSuffix("/events") && change.obj("body").str("kind") == row.str("kind")),
            ref.hasPrefix("local://"), !row.str("uploaded_key").hasPrefix("local://"),
            captureKey(change) == row.str("uploaded_key").fallback(ref)
        else { throw earlierFailure }
        name = filename
        size = bytes
    }
}

let earlierFailure = ServiceError(
    "Couldn’t verify earlier work. Keep this installation and contact your lead before removing it.")

struct EarlierWork {
    var changes: [Record] = []
    var files: [String: EarlierFile] = [:]
    let owner: String
    let notes: [Record]
    let rows: [Record]
    var isEmpty: Bool { changes.isEmpty && notes.isEmpty }

    init(_ rows: [Record], _ drafts: [Record], owner: String = "") throws {
        self.owner = owner
        self.rows = rows
        notes = drafts
        guard Set(rows.map(\.id)).count == rows.count else { throw earlierFailure }
        for item in rows {
            let resource = item.str("resource_id")
            let path = item.str("path")
            let allowed: [String]
            switch item.str("method") {
            case "POST":
                allowed =
                    [
                        "/v1/jobs", "/v1/sites", "/v1/assets", "/v1/jobs/\(resource)/close",
                        "/v1/jobs/\(resource)/cancel",
                    ]
                    + ["events", "abandon", "conclusion", "close"].map { "/v1/sessions/\(resource)/" + $0 }
            case "PATCH": allowed = ["/v1/jobs/" + resource, "/v1/fix-records/" + resource]
            default: throw earlierFailure
            }
            guard UUID(uuidString: item.id) != nil, UUID(uuidString: resource) != nil, allowed.contains(path),
                ["pending", "syncing", "needs_attention"].contains(item.str("status")),
                let body = try JSONSerialization.jsonObject(with: Data(item.str("body_json").utf8)) as? Record
            else { throw earlierFailure }
            var row = wireMutation(item).adding(["body": body])
            for key in ["idempotency_key", "if_match"] where row.str(key).isEmpty { row.removeValue(forKey: key) }
            if let preview = try? JSONSerialization.jsonObject(with: Data(item.str("unit_preview_json").utf8))
                as? Record
            {
                row["unit_preview"] = preview
            }
            if item["local_uri"] != nil {
                files[item.id] = try EarlierFile(item, row)
                row["blob"] = item.str("kind")
                if item.str("uploaded_key").isEmpty { row = replacingCaptureKey(row, nil) }
            }
            guard !captureKey(row).hasPrefix("local://") else { throw earlierFailure }
            if timestamp(item.str("created_at")) != nil { row["queued_at"] = item.str("created_at") }
            let interrupted =
                item.str("status") == "syncing"
                || item.str("status") == "pending" && (Int(item.str("attempts")) ?? 0) > 0
            if interrupted && (row["blob"] == nil || !captureKey(row).isEmpty) {
                row["awaiting_confirmation"] = true
            }
            if item.str("status") == "needs_attention" {
                let code = Int(item.str("last_status_code")) ?? 0
                row["status"] = code
                row["error"] = refusal(code, [:])
                // Expo used the mutation ID as the event ID. Read the exact
                // machine code only, never put the old server message in Sync.
                let reason = item.str("last_error")
                if path == "/v1/assets" || body.id == item.id {
                    if code == 410, reason.hasPrefix("file_missing:"), path == "/v1/assets",
                        row.str("blob") == "photo" || !captureKey(row).trimmed.isEmpty
                    {
                        row["blob"] = "photo"
                        if CaptureTarget(row) == .plate {
                            row["capture_issue"] = captureStamp(row)
                            row["error"] = "The earlier nameplate photo is missing."
                        }
                    } else if let match = ["upload_not_found", "invalid_transition"].first(where: {
                        reason.hasPrefix($0 + ":")
                    }),
                        let held = refusedCapture(row, ["code": match], restored: true)
                    {
                        row = held
                    }
                }
                if code == 409, let value = item["server_current"] as? String,
                    let current = try? JSONSerialization.jsonObject(with: Data(value.utf8)) as? Record
                {
                    row["confirmed_repair"] = repairConflict(row, current)?.summary
                    row["existing_unit"] = unitConflict(row, current)
                }
            }
            changes.append(row)
        }
    }
}
