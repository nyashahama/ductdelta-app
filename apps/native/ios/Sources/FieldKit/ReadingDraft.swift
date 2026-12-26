import Foundation

// Only the local draft carries a save time. A repeated keypress can leave
// the displayed digits unchanged, including the precision of a partial entry.
func draftForSave(_ name:String,_ fields:Record?,_ drafts:Record,now:Date = Date()) -> Record? {
    guard var saved = fields,let route = Route(draft:name),route.page == .reading,route.draft == name,
          !route.id.trimmed.isEmpty,!route.context.trimmed.isEmpty,route.version > 0 else { return fields }
    let reading = saved.str("reading").trimmed
    guard !reading.isEmpty else { return nil }
    let previous = drafts.obj(name)
    if reading == previous.str("reading").trimmed && saved.str("unit").trimmed == previous.str("unit").trimmed {
        saved["_saved_at"] = previous["_saved_at"]
    } else {
        saved["_saved_at"] = now.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds:true))
    }
    return saved
}
