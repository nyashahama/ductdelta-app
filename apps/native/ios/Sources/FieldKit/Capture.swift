import Foundation

/// A nameplate and a visit event carry upload keys in different places. Always
/// retain the original bytes until the corresponding mutation is confirmed.
func captureKey(_ row: Record) -> String {
    let body = row.obj("body")
    return row.str("path") == "/v1/assets" ? body.str("nameplate_photo_key") : body.obj("payload").str("key")
}

func replacingCaptureKey(_ row: Record, _ key: String?) -> Record {
    var body = row.obj("body")
    if row.str("path") == "/v1/assets" {
        body["nameplate_photo_key"] = key
    } else {
        var payload = body.obj("payload")
        payload["key"] = key
        body["payload"] = payload
    }
    return row.adding(["body": body])
}

func wireMutation(_ row: Record) -> Record {
    row.filter { ["id", "resource_id", "method", "path", "body", "if_match", "idempotency_key"].contains($0.key) }
}

let mediaFields = ["plate", "issueAudio"] + (0..<10).map { "issuePhoto" + String($0) }
func draftFiles(_ drafts: Record) -> Set<String> {
    Set(
        drafts.keys.flatMap { draft in
            let fields = drafts.obj(draft)
            return mediaFields.compactMap { key -> String? in
                let file = fields.str("_" + key)
                return UUID(uuidString: file) == nil ? nil : file
            }
        })
}
