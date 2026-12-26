import Foundation

private func compatibleDraft(_ name:String,_ value:Record) -> (Route,[String:String])? {
    if name == "new-job", !value.str("fault").isEmpty || !value.obj("site").isEmpty {
        var draft = ["fault":value.str("fault")]
        let site = value.obj("site")
        if !site.str("name").isEmpty {
            draft["site"] = site.str("name")
            draft["address"] = site.str("address")
            if site.str("kind") == "existing", UUID(uuidString:site.id) != nil {
                draft["siteId"] = site.id
                draft["selectedSite"] = site.str("name")
            }
        }
        return (Route(.new),draft)
    }
    let parts = name.components(separatedBy:":")
    guard parts.count == 2, UUID(uuidString:parts[1]) != nil else { return nil }
    let id = parts[1]
    switch parts[0] {
    case "lead-question" where UUID(uuidString:value.id) != nil:
        let person = value.str("recipient"), text = value.str("text")
        return (Route(.help,id),["question":text,"recipient":person,"_key":value.id,"_fingerprint":person+text.trimmed])
    case "lead-reply" where id == value.id:
        return (Route(.reply,id),["reply":value.str("text")])
    case "follow-up" where value.int("version") > 0 && UUID(uuidString:value.str("asset")) != nil:
        let input = value.obj("input")
        guard planFields.allSatisfy({ input[$0] is String }) else { return nil }
        var fields = Dictionary(uniqueKeysWithValues:planFields.map { ($0,input.str($0)) })
        if UUID(uuidString:value.str("key")) != nil {
            fields["_key"] = value.str("key")
            fields["_fingerprint"] = try? JSONSerialization.data(withJSONObject:input,options:.sortedKeys).base64EncodedString()
        }
        return (Route(.plan,id,value.str("asset"),value.int("version")),fields)
    default: return nil
    }
}

extension EarlierWork {
    func mergeDrafts(_ existing:Record) -> Record {
        var result = existing
        for note in notes {
            let key = note.str("key"), original = note.str("value")
            if let value = try? JSONSerialization.jsonObject(with:Data(original.utf8)) as? Record,
               let (target,fields) = compatibleDraft(key,value), result[target.draft] == nil {
                result[target.draft] = fields
            } else {
                result["earlier:" + uuid7()] = ["name":key,"original":original]
            }
        }
        return result
    }
}
