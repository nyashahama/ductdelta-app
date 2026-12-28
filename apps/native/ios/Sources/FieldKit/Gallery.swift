import Foundation

struct PhotoEntry {
    let event: String
    let address: String
    let change: String
    var draft: DraftPhoto?
    var key: String { draft.map { $0.slot + "-" + $0.file } ?? address }
}

struct DraftPhoto {
    let route: Route
    let slot: String
    let file: String
    let epoch: Int
}

extension Workspace {
    func draftGallery(_ route: Route, _ file: String) -> PhotoGallery? {
        guard signedIn, !updateRequired, route.page == .start, UUID(uuidString: file) != nil else { return nil }
        let fields = issueFields(route)
        let entries = issuePhotos(fields).map { slot in
            PhotoEntry(
                event: "", address: "", change: "",
                draft: DraftPhoto(
                    route: route, slot: slot, file: fields["_" + slot] ?? "", epoch: epoch))
        }
        guard let selected = entries.firstIndex(where: { $0.draft?.file == file }) else { return nil }
        return PhotoGallery(title: MediaStrings.issue, entries: entries, index: selected)
    }

    // A removed or renumbered file cannot silently turn into another image.
    // A staged identifier is never sent over the network.
    func draftImage(_ entry: PhotoEntry) throws -> Data {
        try expireIfNeeded()
        let missing = ServiceError(MediaStrings.unavailableDraft)
        guard let photo = entry.draft, signedIn, !updateRequired, photo.epoch == epoch,
            photo.route.page == .start, photoSlots.contains(photo.slot), !photo.file.isEmpty,
            issueFields(photo.route)["_" + photo.slot] == photo.file
        else { throw missing }
        let job = jobView(try cached(photo.route.path), queue)
        guard job.id == photo.route.id, !photo.route.context.isEmpty, job.str("asset_id") == photo.route.context,
            assignedWork(job, profile.obj("user").id), let bytes = try stagedMedia(photo.file)
        else { throw missing }
        return bytes
    }
}

/// Capture order and selection at the time of the tap. A newly confirmed
/// upload keeps its event ID, so it can be fetched remotely after sync.
struct PhotoGallery: Identifiable {
    let title: String
    let entries: [PhotoEntry]
    var index: Int
    var id: String { entries[index].key }
    var label: String { entries.count == 1 ? title : MediaStrings.title(title, index + 1, entries.count) }

    static func nameplate(_ asset: String) -> PhotoGallery? {
        let path = "/v1/assets/" + asset + "/nameplate"
        guard EvidenceImage(path) != nil else { return nil }
        return PhotoGallery(
            title: MediaStrings.nameplate, entries: [PhotoEntry(event: "", address: path, change: "")], index: 0)
    }
}

func photoGallery(_ session: String, _ events: [Record], _ selected: Record, _ number: Int, _ queue: [Record])
    -> PhotoGallery?
{
    let count = photoCount(selected)
    guard number > 0, number <= count else { return nil }
    let issue = selected.str("kind") == "symptom"
    let step = !issue && selected.obj("payload").int("for_card_seq") > 0
    let title = issue ? MediaStrings.issue : step ? MediaStrings.step : MediaStrings.visit
    let rows =
        issue || step
        ? [selected]
        : events.filter {
            $0.str("kind") == "photo" && $0.obj("payload").int("for_card_seq") == 0
        }.sorted { $0.int("seq") < $1.int("seq") }
    var entries = [PhotoEntry]()
    var index: Int?
    for row in rows {
        let change =
            row.flag("pending")
            ? queue.first { item in
                item.str("resource_id") == session && item.str("blob") == "photo" && item.obj("body").id == row.id
            }?.id ?? "" : ""
        if row.flag("pending") && change.isEmpty { continue }
        for n in 0..<photoCount(row) {
            let path = "/v1/sessions/\(session)/events/\(row.id)/photos/\(n+1)"
            guard EvidenceImage(path) != nil else { continue }
            if row.id == selected.id && n + 1 == number { index = entries.count }
            entries.append(PhotoEntry(event: row.id, address: path, change: change))
        }
    }
    guard let index else { return nil }
    return PhotoGallery(title: title, entries: entries, index: index)
}
