import Foundation

private func linkID(_ value:String) -> String? {
    guard value.utf8.count == 36, let id = UUID(uuidString:value),
          id.uuidString != "00000000-0000-0000-0000-000000000000" else { return nil }
    return id.uuidString.lowercased()
}

extension Workspace {
    /// Resolve only a destination. The normal screen load still enforces access
    /// and refreshes the record. Neither credentials nor form data come from a URL.
    func resolveLink(_ address:String,scheme:String = "ductdelta") async throws -> Route? {
        try expireIfNeeded()
        let prefix = scheme + "://"
        guard signedIn, !updateRequired, !scheme.isEmpty, address.utf8.count <= 100,
              address.hasPrefix(prefix) else { return nil }

        // Match the original spelling before any URL decoding or path normalization.
        // Both scheme://job/id and scheme:///job/id are used by mobile senders.
        let raw = address.dropFirst(prefix.count)
        let path = String(raw.first == "/" ? raw.dropFirst() : raw)
        let user = profile.obj("user")
        let lead = ["lead","admin"].contains(user.str("role"))
        switch path {
        case "": return Route(.day)
        case "library": return Route(.library)
        case "me": return Route(.profile)
        case "profile/about": return Route(.account)
        case "profile/devices": return Route(.devices)
        case "profile/drafts": return Route(.drafts)
        case "find-job": return Route(.find)
        case "history": return Route(.history)
        case "sync","sync/attention": return Route(.sync)
        case "help": return lead ? Route(.inbox) : nil
        default: break
        }

        let parts = path.components(separatedBy:"/")
        let help = parts.count == 3 && parts[0] == "session" && parts[2] == "help"
        guard parts.count == 2 || help, let id = linkID(parts[1]) else { return nil }
        switch parts[0] {
        case "job": return Route(.job,id)
        case "asset": return Route(.unit,id)
        case "fix": return Route(.report,id)
        case "page": return Route(.document,id)
        case "help": return lead ? Route(.reply,id) : nil
        case "manual":
            let unit = try await get("/assets/"+id)
            guard unit.id == id, unit.flag("has_manuals"),
                  let model = linkID(unit.str("equipment_model_id")) else { return nil }
            return Route(.library,id,model)
        case "session":
            let visit = try await get("/sessions/"+id)
            guard visit.id == id, let parent = linkID(visit.str("job_id")) else { return nil }
            let job = try await get("/jobs/"+parent)
            guard job.id == parent else { return nil }
            guard visitWritable(job,visit,user.id,queue) else { return Route(.job,parent) }
            return help ? Route(.help,id) : Route(.visit,id,parent)
        default: return nil
        }
    }
}
