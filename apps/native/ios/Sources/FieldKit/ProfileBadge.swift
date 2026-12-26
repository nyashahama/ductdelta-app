import Foundation

/// An empty result lets Day and Profile show the account icon.
func technicianInitials(_ name: String) -> String {
    // A letter can expand when uppercased (ß → SS). Take one grapheme afterwards.
    let upper = name.uppercased().precomposedStringWithCanonicalMapping
    let words = upper.split(whereSeparator: \.isWhitespace)
    guard let first = words.first, let last = words.last else { return "" }
    return String(first.prefix(1)) + (words.count > 1 ? String(last.prefix(1)) : "")
}
