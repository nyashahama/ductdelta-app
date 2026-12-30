import Foundation

struct UnitIdentity {
    let title: String
    fileprivate let captionParts: [String]
    let spoken: String
    let equipment: String
    let serial: String

    var caption: String { captionParts.joinedNonEmpty() }
    var stackedCaption: String { captionParts.joinedNonEmpty("\n") }
}

/// The title is read separately. Reserve space beside the model for the serial
/// suffix, keeping complete identifiers for screen readers and repair reports.
func visitUnit(_ asset: Record) -> UnitIdentity {
    let model = asset.str("model_text").trimmed
    let equipment = [asset.str("manufacturer_text").trimmed, model].joinedNonEmpty(" ")
    let serial = asset.str("serial").trimmed
    let title = asset.str("site_name").trimmed.fallback(equipment).fallback(JobStrings.needsUnit)
    let name = title == equipment || title == model ? "" : equipment
    let spoken = [name, serial.isEmpty ? "" : UnitStrings.serialLabel(serial)].joinedNonEmpty(". ")

    let limit = serial.isEmpty ? 32 : 12
    var label = name
    if !name.isEmpty && (!serial.isEmpty || name.unicodeScalars.count > limit) {
        label = model.fallback(name)
    }
    if label.unicodeScalars.count > limit {
        label = String(label.unicodeScalars.prefix(limit - 1)) + "…"
    }
    let suffix = serial.unicodeScalars.count > 14 ? "…" + String(serial.unicodeScalars.suffix(12)) : serial
    let parts = [label, suffix.isEmpty ? "" : UnitStrings.shortSerial(suffix)]
    return UnitIdentity(title: title, captionParts: parts, spoken: spoken, equipment: equipment, serial: serial)
}
