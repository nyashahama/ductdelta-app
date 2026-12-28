import Foundation

private func compatibleDraft(_ name: String, _ value: Record) -> (Route, [String: String])? {
    if name == "new-job", !value.str("fault").isEmpty || !value.obj("site").isEmpty {
        var draft = ["fault": value.str("fault")]
        if UUID(uuidString: value.id) != nil { draft["_newID"] = value.id }
        let site = value.obj("site")
        if !site.str("name").isEmpty {
            draft["site"] = site.str("name")
            draft["address"] = site.str("address")
            if site.str("kind") == "existing", UUID(uuidString: site.id) != nil {
                draft["siteId"] = site.id
                draft["selectedSite"] = site.str("name")
                if site.int("version") > 0 { draft["siteVersion"] = String(site.int("version")) }
            }
        }
        return (Route(.new), draft)
    }
    let parts = name.components(separatedBy: ":")
    guard parts.count == 2, UUID(uuidString: parts[1]) != nil else { return nil }
    let id = parts[1]
    switch parts[0] {
    case "lead-question" where UUID(uuidString: value.id) != nil:
        let person = value.str("recipient")
        let text = value.str("text")
        return (
            Route(.help, id),
            ["question": text, "recipient": person, "_key": value.id, "_fingerprint": person + text.trimmed]
        )
    case "lead-reply" where id == value.id:
        return (Route(.reply, id), ["reply": value.str("text")])
    case "follow-up" where value.int("version") > 0:
        let input = value.obj("input")
        guard value["asset"] is NSNull || UUID(uuidString: value.str("asset")) != nil,
            planFields.allSatisfy({ input[$0] is String })
        else { return nil }
        var fields = Dictionary(uniqueKeysWithValues: planFields.map { ($0, input.str($0)) })
        if UUID(uuidString: value.str("key")) != nil {
            fields["_key"] = value.str("key")
            fields["_fingerprint"] = try? JSONSerialization.data(withJSONObject: input, options: .sortedKeys)
                .base64EncodedString()
        }
        return (Route(.plan, id, value.str("asset"), value.int("version")), fields)
    default: return nil
    }
}

extension EarlierWork {
    func mergeDrafts(_ existing: Record) -> Record {
        var result = existing
        for note in notes {
            let key = note.str("key")
            let original = note.str("value")
            if let value = try? JSONSerialization.jsonObject(with: Data(original.utf8)) as? Record,
                let (target, fields) = compatibleDraft(key, value), result[target.draft] == nil
            {
                result[target.draft] = fields
            } else {
                result["earlier:" + uuid7()] = ["name": key, "original": original]
            }
        }
        return result
    }
}

/// Keep unconverted or conflicting entries readable without applying their
/// measurements, recipients or service verdict to a different visit.
struct EarlierNote {
    let title: String
    let text: String
    let canCopy: Bool
    init(_ item: Record) {
        let name = item.str("name")
        let category = name.components(separatedBy: ":").first ?? ""
        title =
            [
                "new-job": Page.new.title, "repair": DraftStrings.repairNotes, "site": CommonStrings.site,
                "lead-question": LeadStrings.question,
                "lead-reply": LeadStrings.reply, "follow-up": Page.plan.title, "reading": CommonStrings.reading,
            ][category] ?? DraftStrings.earlier
        let raw = item.str("original")
        let decoded = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? Record
        let guided =
            name.hasPrefix("repair:session:")
            && (!(decoded?["proposal"] is NSNull) || decoded?.flag("technicianStopped") == true)
        canCopy = !guided
        if guided {
            let note = decoded?.obj("form").str("notes").trimmed ?? ""
            text = [
                DraftStrings.reviewVisit,
                note.isEmpty ? "" : ReportStrings.privateNotes + "\n" + note,
            ].joinedNonEmpty("\n\n")
            return
        }
        guard let data = decoded else {
            text = raw
            return
        }
        func values(_ node: Any, _ label: String = "") -> [String] {
            if let record = node as? Record {
                return record.keys.sorted().filter { !["key", "evidence"].contains($0) }.flatMap { key in
                    values(record[key] ?? NSNull(), [label, key.words].joinedNonEmpty())
                }
            }
            if let rows = node as? [Any] {
                return rows.enumerated().flatMap { values($0.element, label + " " + String($0.offset + 1)) }
            }
            if node is NSNull { return [] }
            let value = String(describing: node).trimmed
            return value.isEmpty ? [] : [label + " · " + value]
        }
        text = values(data).joinedNonEmpty("\n").fallback(raw)
    }
}

func draftPreview(_ target: Route, _ draft: Record) -> String {
    if target.page == .edit { return DraftStrings.checkReport }
    if [Page.help, .reply].contains(target.page) {
        return DraftStrings.unsentReference(String(target.id.suffix(8)))
    }
    if target.page == .repair && guidedRepair(draft) { return DraftStrings.originalVisit }
    if target.page == .new { return singleLine(draft.str("site")).fallback(DraftStrings.noSite) }
    return DraftStrings.checkJob
}
