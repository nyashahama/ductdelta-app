import Foundation

struct VisitLogLink: Identifiable, Hashable {
    let id: String, job: String, detail: String
}
struct VisitIndex {
    var latest: VisitLogLink?
    var earlier = [VisitLogLink]()
}

// Use the company calendar for display, real instants for ordering. Include
// seconds and then an ordinal only when two local times would look identical.
func visitIndex(_ job: String, _ entries: [Record], _ session: Record, _ zone: TimeZone) -> VisitIndex {
    var result = VisitIndex()
    guard validEditID(job) else { return result }
    let current = session.str("job_id") == job && validEditID(session.id) ? session.id : ""
    let ended = !current.isEmpty && session.str("status") == "abandoned"
    var seen = Set<String>()
    var rows = entries.filter {
        validEditID($0.id) && $0.str("job_id") == job && ($0.id != current || ended) && seen.insert($0.id).inserted
    }
    if ended && !seen.contains(current) { rows.append(session) }
    guard !rows.isEmpty else { return result }
    let clock = DateFormatter()
    clock.locale = Locale(identifier: "en_US_POSIX")
    clock.timeZone = zone
    clock.dateFormat = "d MMM yyyy · HH:mm:ss"
    struct Timed {
        let row: Record, time: Date, stamp: String
        var minute: String { String(stamp.dropLast(3)) }
    }
    let ordered = rows.map { row in
        let time = reportTime(row.str("ended_at"))
        return Timed(row: row, time: time ?? .distantPast, stamp: time.map { clock.string(from: $0) } ?? "")
    }.sorted { ($0.time, $0.row.id) < ($1.time, $1.row.id) }
    let minutes = Dictionary(grouping: ordered, by: \.minute)
    let seconds = Dictionary(grouping: ordered, by: \.stamp)
    var counts = [String: Int]()
    for item in ordered {
        let id = item.row.id
        let reason = endReason(item.row.str("reason")).fallback("Diagnosis ended")
        let steps = id == current ? session.number("step_count") as? Int : nil
        let detail = steps.flatMap { $0 >= 0 ? ($0 == 1 ? "1 step" : String($0) + " steps") : nil } ?? ""
        let date = minutes[item.minute]?.count == 1 ? item.minute : item.stamp
        counts[item.stamp, default: 0] += 1
        let count = seconds[item.stamp]?.count ?? 1
        let order = count > 1 ? "\(counts[item.stamp,default:0]) of \(count)" : ""
        let link = VisitLogLink(id: id, job: job, detail: [reason, detail, date, order].joinedNonEmpty())
        if id == current { result.latest = link } else { result.earlier.append(link) }
    }
    result.earlier.reverse()
    return result
}
