import Foundation

/// Fold only related changes into the work-order preview. A locally selected
/// unit must never supersede a newer server assignment.
func jobView(_ original:Record,_ queue:[Record]) -> Record {
    let id = original.id, session = original.obj("session").id
    let rows = queue.filter { row in
        row.str("resource_id") == id || (!session.isEmpty && row.str("resource_id") == session &&
            (row.str("path").hasSuffix("/close") || row.str("path").hasSuffix("/abandon")))
    }
    guard !rows.isEmpty else { return original }
    let creating = rows.first { $0.str("path") == "/v1/jobs" && $0.obj("body").id == id }
    var job = original
    if let creating, original.int("version") == 0 {
        job = creating.obj("body").adding(["status":"open","version":1])
    }
    let refused = rows.contains { $0["error"] != nil }
    job["pending"] = true
    job["refused"] = refused
    job["can_identify"] = !refused && creating != nil && rows.count == 1 && job.str("asset_id").isEmpty
    guard !refused, let patch = rows.last(where:{ $0.str("path") == "/v1/jobs/" + id && $0.str("method") == "PATCH" }),
          patch.str("if_match") == "\"\(job.int("version"))\"" else { return job }
    let unit = patch.obj("body").str("asset_id")
    guard !unit.isEmpty else { return job }
    let added = rows.first { $0.str("path") == "/v1/assets" && $0.obj("body").id == unit }
    var asset = patch.obj("unit_preview").id == unit ? patch.obj("unit_preview") : added?.obj("body") ?? [:]
    if let site = rows.first(where:{ $0.str("path") == "/v1/sites" && $0.obj("body").id == asset.str("site_id") })?.obj("body") {
        asset["site_name"] = site.str("name")
        asset["site_address"] = site.str("address")
    }
    job["asset_id"] = unit
    job["asset"] = asset.id == unit ? asset : ["id":unit]
    return job
}
