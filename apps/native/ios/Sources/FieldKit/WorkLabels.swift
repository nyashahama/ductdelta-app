import Foundation

struct WorkLabel:Equatable {
    let detail:String
    let picker:String
}

private struct WorkRow {
    let id:String
    let short:String
    let full:String
    let opened:String

    init(_ job:Record) {
        let asset = job.obj("asset"), unit = visitUnit(asset)
        id = job.id
        opened = job.str("opened_at")
        short = [singleLine(job.str("external_ref")),singleLine(unit.title)].joinedNonEmpty()
        full = [short,singleLine(asset.str("site_address")),unit.title == unit.equipment ? "" : singleLine(unit.equipment),
                unit.serial.isEmpty ? "" : "S/N " + singleLine(unit.serial)].joinedNonEmpty()
    }
}

/// Pass one visible group (one local completion date in History) after withJobSite.
/// Compare wall times for display, then actual instants to order a repeated hour.
func workLabels(_ jobs:[Record],_ zone:TimeZone) -> [String:WorkLabel] {
    var labels = [String:WorkLabel]()
    let clock = DateFormatter()
    clock.locale = Locale(identifier:"en_US_POSIX")
    clock.timeZone = zone
    clock.dateFormat = "d MMM yyyy, HH:mm:ss"
    let precise = Date.ISO8601FormatStyle(includingFractionalSeconds:true)
    let rows = jobs.map(WorkRow.init)
    let titles = Dictionary(grouping:rows) { $0.short.lowercased() }
    for group in Dictionary(grouping:rows,by:{ $0.full.lowercased() }).values {
        if group.count == 1,let row = group.first {
            let unique = titles[row.short.lowercased()]?.count == 1
            labels[row.id] = WorkLabel(detail:"",picker:unique ? row.short : row.full)
            continue
        }
        let times = group.map { row in
            let instant = (try? precise.parse(row.opened)) ?? timestamp(row.opened)
            let stamp = instant.map(clock.string(from:)) ?? ""
            return (row:row,instant:instant,stamp:stamp)
        }
        let minutes = Dictionary(grouping:times) { String($0.stamp.dropLast(3)) }
        for (second,ties) in Dictionary(grouping:times,by:{ $0.stamp }) {
            let minute = String(second.dropLast(3))
            let stamp = minutes[minute]?.count == 1 ? minute : second
            let sorted = ties.sorted {
                ($0.instant ?? .distantPast,$0.row.id) < ($1.instant ?? .distantPast,$1.row.id)
            }
            for (index,item) in sorted.enumerated() {
                let number = sorted.count > 1 ? "\(index + 1) of \(sorted.count)" : ""
                let detail = stamp.isEmpty ? (number.isEmpty ? "" : "Visit " + number)
                    : ["Opened " + stamp,number].joinedNonEmpty()
                labels[item.row.id] = WorkLabel(detail:detail,picker:[item.row.full,detail].joinedNonEmpty())
            }
        }
    }
    return labels
}
