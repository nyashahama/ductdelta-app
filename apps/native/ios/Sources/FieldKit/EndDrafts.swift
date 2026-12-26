import Foundation

#if canImport(CryptoKit)
import CryptoKit
#endif

// Local review markers never enter the request. Preserve a newer edit even
// when an acknowledgement arrives after sign-in or a process restart.
func localStamp(_ data: Data) -> String {
    #if canImport(CryptoKit)
    return Data(SHA256.hash(data: data)).base64EncodedString()
    #else
    return data.base64EncodedString()
    #endif
}

func endingDrafts(_ edits: Record, job: String, visit: String, closing: Bool) -> [String: String] {
    var result = [String: String]()
    for key in edits.keys {
        guard let source = Route(draft: key), source.draft == key, let form = edits[key] as? [String: String] else {
            continue
        }
        switch source.page {
        case .repair:
            let origin = (form["_evidence"] ?? "").prefix(while: { $0 != "\n" })
            guard source.id == job, origin.isEmpty ? closing : origin == visit else { continue }
        case .reading, .visit:
            guard !visit.isEmpty, source.id == visit, source.context == job else { continue }
        case .identify:
            guard closing, source == Route(.identify, job, "", 1), form["_jobSite"] == job else { continue }
        default: continue
        }
        guard let bytes = try? JSONSerialization.data(withJSONObject: form, options: .sortedKeys) else { continue }
        result[key] = localStamp(bytes)
    }
    return result
}

func endMatches(_ row: Record, _ job: Record) -> Bool {
    (row["end_job"] == nil || row.str("end_job") == job.id)
        && (row["end_asset"] == nil || row.str("end_asset") == job.str("asset_id"))
}

extension Workspace {
    func bindEnding(_ row: Record, _ source: Route?, _ edits: Record) throws -> Record {
        guard row["error"] == nil, row["status"] == nil else { return row }
        let id = row.str("resource_id")
        let path = row.str("path")
        let ends = path == "/v1/sessions/" + id + "/abandon"
        let session = ends || path == "/v1/sessions/" + id + "/close"
        guard session || path == "/v1/jobs/" + id + "/close" || path == "/v1/jobs/" + id + "/cancel",
            row.str("method") == "POST", validReportSession(id)
        else { return row }
        var job = id
        if session {
            let known = try cached("/sessions/" + id).str("job_id")
            let formJob = source?.page == .repair ? source?.id : source?.page == .visit ? source?.context : nil
            guard formJob == nil || known.isEmpty || known == formJob else {
                throw ServiceError("Check the work order before ending this visit.")
            }
            job = known.fallback(formJob ?? "")
        }
        guard validReportSession(job) else { return row }
        var next = row
        next["end_job"] = job
        if source?.page == .repair { next["end_asset"] = source?.context }
        next["end_drafts"] = endingDrafts(edits, job: job, visit: session ? id : "", closing: !ends)
        return next
    }
}

// Called only for uniquely matched, verified successes. Persist draft
// retirement in the same journal write that retires their queued change.
func confirmedDrafts(_ edits: Record, _ sent: [Record], _ receipts: [Record]) -> Record {
    var result = edits
    for ack in receipts where (200...299).contains(ack.int("status")) {
        guard let row = sent.first(where: { $0.id == ack.id }), let marked = row["end_drafts"] as? [String: String],
            !marked.isEmpty
        else { continue }
        let job = row.str("end_job")
        let visit = row.str("path").hasPrefix("/v1/sessions/") ? row.str("resource_id") : ""
        let current = endingDrafts(result, job: job, visit: visit, closing: !row.str("path").hasSuffix("/abandon"))
        for (key, stamp) in marked where current[key] == stamp {
            if Route(draft: key)?.page == .identify {
                removeJobSite(job, &result)
            } else {
                result.removeValue(forKey: key)
            }
        }
    }
    return result
}
