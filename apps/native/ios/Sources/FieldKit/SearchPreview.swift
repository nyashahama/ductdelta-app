import Foundation

/// Keep short reports intact, even when the search matched the site or serial.
func searchPreview(_ text: String, matching query: String = "") -> String {
    guard text.prefix(141).count > 140 else { return text }
    return searchExcerpt(text, matching: query)
}

/// A saved manual can list several similar parts in its first 140 characters.
/// Show the match in context on every page, even a short one.
func searchExcerpt(_ text: String, matching query: String) -> String {
    let flat = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    let term = query.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    guard !term.isEmpty, let match = flat.range(of: term, options: .caseInsensitive) else {
        guard flat.prefix(141).count > 140 else { return flat }
        return String(flat.prefix(139)).trimmed + "…"
    }
    // Prefer a nearby sentence or word boundary to keep a part number intact.
    let prefix = flat[..<match.lowerBound]
    let sentence =
        [". ", "? ", "! "].compactMap { prefix.range(of: $0, options: .backwards)?.upperBound }.max()
        ?? flat.startIndex
    let word = prefix.lastIndex(of: " ").map { flat.index(after: $0) } ?? flat.startIndex
    let start = prefix[sentence...].count <= 18 ? sentence : prefix[word...].count <= 18 ? word : match.lowerBound
    let end = flat.index(match.upperBound, offsetBy: 70, limitedBy: flat.endIndex) ?? flat.endIndex
    return (start > sentence ? "…" : "") + String(flat[start..<end]) + (end < flat.endIndex ? "…" : "")
}
