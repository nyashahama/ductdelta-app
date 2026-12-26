import Foundation

// Pages can be shared by several equipment models. Keep one copy of each
// page and replace the model's membership, codes and parts as one snapshot.
struct ManualIndex {
    let models:[Record]
    let byID:[String:Record]
    init(_ saved:Record = [:]) {
        models = saved.rows("models")
        byID = saved["pages"] as? [String:Record] ?? [:]
    }
    var snapshot:Record { ["models":models,"pages":byID] }
    func page(_ id:String) -> Record { byID[id] ?? [:] }
    func model(_ id:String) -> Record { models.first { $0.id == id } ?? [:] }
    func pages(_ modelID:String = "",_ document:String = "") -> [Record] {
        let all = modelID.isEmpty ? Array(byID.values) : model(modelID).strings("ids").compactMap { byID[$0] }
        return all.filter { document.isEmpty || $0.str("document_id") == document }.sorted {
            let lhs = ($0.str("document_title"),$0.str("document_id"),$0.int("number"))
            let rhs = ($1.str("document_title"),$1.str("document_id"),$1.int("number"))
            return lhs < rhs
        }
    }
    func exact(_ modelID:String,_ document:String,_ number:Int) -> Record? {
        guard number > 0, !document.isEmpty else { return nil }
        let candidates = pages(modelID,document).filter { $0.int("number") == number }
        return candidates.count == 1 ? candidates[0] : nil
    }
    func neighbour(_ id:String,_ delta:Int,modelID:String = "") -> Record? {
        guard let item = byID[id], delta == -1 || delta == 1 else { return nil }
        return exact(modelID,item.str("document_id"),item.int("number")+delta)
    }
    func matches(_ modelID:String,_ text:String,_ kind:String) -> [Record] {
        let selection = models.filter { modelID.isEmpty || $0.id == modelID }
        let list = selection.flatMap { $0.rows("fault_codes") } + selection.flatMap { $0.rows("parts") } + pages(modelID)
        var seen = Set<String>()
        let query = text.trimmed
        return list.filter { item in
            guard seen.insert(item.id).inserted, kind.isEmpty || item.str("kind") == kind else { return false }
            if query.isEmpty { return true }
            let search = ["document_title","text","code","meaning","part_number","description"].map(item.str) + item.strings("probable_causes")
            return search.contains { $0.localizedCaseInsensitiveContains(query) }
        }
    }
    func removing(page id:String) -> ManualIndex {
        let kept = models.map { model -> Record in
            guard model.strings("ids").contains(id) else { return model }
            return model.adding(["ids":model.strings("ids").filter { $0 != id },"checked":0,
                "parts":model.rows("parts").filter { $0.str("page_id") != id },
                "fault_codes":model.rows("fault_codes").filter { $0.str("page_id") != id }])
        }
        return ManualIndex(["models":kept,"pages":byID.filter { $0.key != id }])
    }
    func accept(_ bundle:Record,model id:String,title:String) throws -> ManualIndex {
        let invalid = ServiceError("These references don't match the unit or source pages. Refresh the unit and try again.")
        guard !id.isEmpty,bundle.str("equipment_model_id") == id,let items = bundle["pages"] as? [Record],
              bundle["fault_codes"] is [Record], bundle["parts"] is [Record] else { throw invalid }
        var fresh = [String:Record]()
        var positions = Set<String>()
        for var item in items {
            let number = item.int("number"), document = item.str("document_id")
            guard !item.id.isEmpty, !document.isEmpty, number > 0, number < Int.max,
                  item["warnings"] is [String], item["text"] is String, !item.str("document_title").isEmpty,
                  fresh[item.id] == nil, positions.insert(document + "#" + String(number)).inserted else { throw invalid }
            if let old = byID[item.id], old.str("document_id") != document || old.int("number") != number { throw invalid }
            item["scan"] = !item.str("image_url").isEmpty
            item.removeValue(forKey:"image_url")
            fresh[item.id] = item
        }
        var entry:Record = ["id":id,"title":title,"checked":Int(Date().timeIntervalSince1970),"ids":items.map(\.id)]
        for (key,kind) in [("parts","parts"),("fault_codes","fault_table")] {
            entry[key] = try bundle.rows(key).map { row -> Record in
                guard !row.id.isEmpty,let source = fresh[row.str("page_id")],
                      source.str("document_id") == row.str("document_id"),
                      source.int("number") == row.int("page_number") else { throw invalid }
                return row.adding(["kind":kind,"document_title":source.str("document_title")])
            }
        }
        let remaining = models.filter { $0.id != id }
        let shared = Set(remaining.flatMap { $0.strings("ids") })
        let pages = byID.filter { shared.contains($0.key) }.merging(fresh) { _,new in new }
        return ManualIndex(["models":[entry]+remaining,"pages":pages])
    }
}

struct Scan {
    let id:String
    let bytes:Int
    let used:Int
    var saved:Record { ["id":id,"bytes":bytes,"used":used] }
}

func scanEvictions(_ scans:[Scan],_ bytes:Int,protected:Set<String>,limit:Int = 250_000_000) -> [String]? {
    guard bytes > 0, bytes <= limit else { return nil }
    var over = scans.reduce(bytes) { $0 + $1.bytes } - limit
    var removed = [String]()
    if over <= 0 { return [] }
    for scan in scans.sorted(by:{ ($0.used,$0.id) < ($1.used,$1.id) }) where !protected.contains(scan.id) {
        removed.append(scan.id)
        over -= scan.bytes
        if over <= 0 { return removed }
    }
    return nil
}
