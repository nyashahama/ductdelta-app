import Foundation

func photoCount(_ event: Record) -> Int {
    if event.str("kind") == "photo" { return 1 }
    let keys = event.obj("payload").strings("photo_keys")
    guard event.str("kind") == "symptom", keys.count <= 10, keys.allSatisfy({ !$0.isEmpty }) else { return 0 }
    return keys.count
}

/// Bind an in-flight preview to the record that controls access to it.
struct EvidenceImage {
    let parent: String

    init?(_ address: String) {
        let p = address.components(separatedBy: "/")
        guard p.first == "", p.count > 2, p[1] == "v1",
            p.dropFirst().allSatisfy({ $0.range(of: "^[a-zA-Z0-9_-]{1,100}$", options: .regularExpression) != nil })
        else { return nil }
        if p.count == 5, p[2] == "assets", p[4] == "nameplate" {
            parent = "/assets/" + p[3]
        } else if p.count == 8, p[2] == "sessions", p[4] == "events", p[6] == "photos",
            let index = Int(p[7]), (1...10).contains(index), String(index) == p[7]
        {
            parent = "/sessions/" + p[3]
        } else {
            return nil
        }
    }
}
