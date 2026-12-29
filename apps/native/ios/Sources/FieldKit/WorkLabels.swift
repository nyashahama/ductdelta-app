import Foundation

struct WorkLabel: Equatable {
    let detail: String
    let picker: String
    var expanded = false
}

private struct WorkRow {
    let id: String
    let short: String
    let full: String
    let date: String
    let action: String

    init(_ job: Record, _ search: Bool) {
        let asset = job.obj("asset")
        let unit = visitUnit(asset)
        id = job.id
        let status = job.str("status")
        let completed = search && ["closed", "cancelled"].contains(status) && !job.str("closed_at").isEmpty
        date = job.str(completed ? "closed_at" : "opened_at")
        action = completed ? (status == "closed" ? JobStrings.closed : LeadStrings.cancelled) : JobStrings.opened
        short = [singleLine(job.str("external_ref")), singleLine(unit.title)].joinedNonEmpty()
        full = [
            short, singleLine(asset.str("site_address")),
            unit.title == unit.equipment ? "" : singleLine(unit.equipment),
            unit.serial.isEmpty ? "" : UnitStrings.shortSerial(singleLine(unit.serial)),
        ].joinedNonEmpty()
    }
}

/// Pass one visible group (one local completion date in History) after withJobSite.
/// Compare wall times for display, then actual instants to order a repeated hour.
func workLabels(_ jobs: [Record], _ zone: TimeZone, search: Bool = false) -> [String: WorkLabel] {
    var labels = [String: WorkLabel]()
    let clock = DateFormatter()
    clock.locale = Locale(identifier: "en_US_POSIX")
    clock.timeZone = zone
    clock.dateFormat = "d MMM yyyy, HH:mm:ss"
    let precise = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    let rows = jobs.map { WorkRow($0, search) }
    let titles = Dictionary(grouping: rows) { $0.short.lowercased() }
    for group in Dictionary(grouping: rows, by: { $0.full.lowercased() }).values {
        if !search, group.count == 1, let row = group.first {
            let unique = titles[row.short.lowercased()]?.count == 1
            labels[row.id] = WorkLabel(detail: "", picker: unique ? row.short : row.full, expanded: !unique)
            continue
        }
        let times = group.map { row in
            let instant = (try? precise.parse(row.date)) ?? timestamp(row.date)
            let stamp = instant.map(clock.string(from:)) ?? ""
            return (row: row, instant: instant, stamp: stamp)
        }
        let minutes = Dictionary(grouping: times) { String($0.stamp.dropLast(3)) }
        for (second, ties) in Dictionary(grouping: times, by: { $0.stamp }) {
            let minute = String(second.dropLast(3))
            let stamp = minutes[minute]?.count == 1 ? minute : second
            let sorted = ties.sorted {
                ($0.instant ?? .distantPast, $0.row.id) < ($1.instant ?? .distantPast, $1.row.id)
            }
            for (index, item) in sorted.enumerated() {
                let number = sorted.count > 1 ? CommonStrings.position(index + 1, sorted.count) : ""
                let detail =
                    stamp.isEmpty
                    ? (number.isEmpty ? "" : JobStrings.visit(number))
                    : [item.row.action + " " + stamp, number].joinedNonEmpty()
                labels[item.row.id] = WorkLabel(detail: detail, picker: [item.row.full, detail].joinedNonEmpty(), expanded: true)
            }
        }
    }
    return labels
}

func visitDates(_ jobs: [Record], _ zone: TimeZone) -> [String: String] {
    workLabels(jobs, zone, search: true).mapValues(\.detail)
}

// Keep every distinguishing field when two jobs have the same reference and site.
func dayContext(_ job: Record, _ label: WorkLabel?) -> String {
    let asset = job.obj("asset")
    let unit = visitUnit(asset)
    guard label?.expanded == true else { return unit.caption }
    return [
        singleLine(asset.str("site_address")), unit.title == unit.equipment ? "" : unit.equipment,
        unit.serial.isEmpty ? "" : UnitStrings.shortSerial(unit.serial), label?.detail ?? "",
    ].joinedNonEmpty()
}
