import Foundation

struct PhotoEntry {
    let event:String
    let address:String
    let change:String
}

/// Capture order and selection at the time of the tap. A newly confirmed
/// upload keeps its event ID, so it can be fetched remotely after sync.
struct PhotoGallery:Identifiable {
    let title:String
    let entries:[PhotoEntry]
    var index:Int
    var id:String { entries[index].address }
    var label:String { entries.count == 1 ? title : "\(title) \(index+1) of \(entries.count)" }

    static func nameplate(_ asset:String) -> PhotoGallery? {
        let path = "/v1/assets/" + asset + "/nameplate"
        guard EvidenceImage(path) != nil else { return nil }
        return PhotoGallery(title:"Nameplate",entries:[PhotoEntry(event:"",address:path,change:"")],index:0)
    }
}

func photoGallery(_ session:String,_ events:[Record],_ selected:Record,_ number:Int,_ queue:[Record]) -> PhotoGallery? {
    let count = photoCount(selected)
    guard number > 0,number <= count else { return nil }
    let issue = selected.str("kind") == "symptom"
    let step = !issue && selected.obj("payload").int("for_card_seq") > 0
    let title = issue ? "Issue photo" : step ? "Step photo" : "Visit photo"
    let rows = issue || step ? [selected] : events.filter {
        $0.str("kind") == "photo" && $0.obj("payload").int("for_card_seq") == 0
    }.sorted { $0.int("seq") < $1.int("seq") }
    var entries = [PhotoEntry](), index:Int?
    for row in rows {
        let change = row.flag("pending") ? queue.first { item in
            item.str("resource_id") == session && item.str("blob") == "photo" && item.obj("body").id == row.id
        }?.id ?? "" : ""
        if row.flag("pending") && change.isEmpty { continue }
        for n in 0..<photoCount(row) {
            let path = "/v1/sessions/\(session)/events/\(row.id)/photos/\(n+1)"
            guard EvidenceImage(path) != nil else { continue }
            if row.id == selected.id && n + 1 == number { index = entries.count }
            entries.append(PhotoEntry(event:row.id,address:path,change:change))
        }
    }
    guard let index else { return nil }
    return PhotoGallery(title:title,entries:entries,index:index)
}
