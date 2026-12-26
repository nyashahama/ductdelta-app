import Foundation

func helpVisit(_ path: String) -> String? {
    let parts = path.split(separator: "/")
    guard parts.count == 3, parts.first == "sessions", parts.last == "help" else { return nil }
    return String(parts[1])
}

func cacheAllowed(_ path: String) -> Bool {
    let route = String(path.prefix(while: { $0 != "?" }))
    return !route.hasPrefix("/library/") && route != "/help" && !route.hasPrefix("/help/") && route != "/auth/sessions" && !route.hasSuffix("/follow-up")
}

func helpCopy(_ data: Record, _ visit: String, _ user: String) -> Record {
    let answers = data.rows("requests").filter {
        !$0.id.isEmpty && $0.str("session_id") == visit && $0.str("requested_by") == user &&
            $0.str("status") == "answered" && !$0.str("reply").trimmed.isEmpty
    }
    return ["saved":true,"requests":answers]
}

func sentQuestion(_ row: Record, _ id: String, _ session: String, _ user: String, _ recipient: String, _ text: String) -> Bool {
    !id.isEmpty && row.id == id && row.str("session_id") == session && row.str("requested_by") == user &&
        row.str("recipient_id") == recipient && row.str("question") == text && !text.isEmpty
}

func sentReply(_ row: Record, _ id: String, _ recipient: String, _ text: String) -> Bool {
    !id.isEmpty && row.id == id && row.str("recipient_id") == recipient && row.str("status") == "answered" &&
        !text.isEmpty && row.str("reply") == text
}

extension FieldModel {
    var waitingForReply: Bool {
        route.page == .help && !busy && !workspace.offline && record.rows("requests").contains {
            ["sent","acknowledged"].contains($0.str("status"))
        }
    }

    // A successful read can recover a lost POST. A competing edit remains a draft.
    func reconcileMessages(_ data:Record) throws {
        guard !data.flag("saved") else { return }
        let matches = route.page == .help ? data.rows("requests").contains {
            sentQuestion($0,field("_key"),route.id,user.id,field("recipient"),field("question"))
        } : sentReply(data,route.id,user.id,field("reply"))
        if matches {
            try workspace.saveDraft(route.draft,fields:nil)
            clearForm()
            notice = "Delivery confirmed"
        }
    }
}
