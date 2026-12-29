import Foundation

struct SiteAddress {
    let text: String
    let maps: URL

    init?(_ address: String) {
        let value = address.trimmed
        let safe = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
        guard !value.isEmpty, !value.utf8.contains(0),
            let term = value.addingPercentEncoding(withAllowedCharacters: safe),
            let url = URL(string: "https://maps.apple.com/?q=" + term)
        else { return nil }
        text = value
        maps = url
    }
}
