package com.ductdelta.mobile

data class UnitIdentity(
    val title: String,
    val caption: String,
    val spoken: String,
    val equipment: String,
    val serial: String,
)

// The title is read separately. Reserve space beside the model for the serial
// suffix, keeping complete identifiers for screen readers and repair reports.
fun visitUnit(asset: Record): UnitIdentity {
    val model = asset.str("model_text").trim()
    val equipment =
        listOf(asset.str("manufacturer_text").trim(), model)
            .filter { it.isNotEmpty() }
            .joinToString(" ")
    val serial = asset.str("serial").trim()
    val title = asset.str("site_name").trim().ifEmpty { equipment }.ifEmpty { JobStrings.needsUnit }
    val name = if (title == equipment || title == model) "" else equipment
    val spoken =
        listOf(name, if (serial.isEmpty()) "" else UnitStrings.serialLabel(serial))
            .filter { it.isNotEmpty() }
            .joinToString(". ")

    val limit = if (serial.isEmpty()) 32 else 12
    var label = name
    if (name.isNotEmpty() && (serial.isNotEmpty() || name.codePointCount(0, name.length) > limit)) {
        label = model.ifEmpty { name }
    }
    if (label.codePointCount(0, label.length) > limit) {
        label = label.substring(0, label.offsetByCodePoints(0, limit - 1)) + "…"
    }
    val suffix =
        if (serial.codePointCount(0, serial.length) > 14)
            "…" + serial.substring(serial.offsetByCodePoints(serial.length, -12))
        else serial
    val caption = joined(label, if (suffix.isEmpty()) "" else UnitStrings.shortSerial(suffix))
    return UnitIdentity(title, caption, spoken, equipment, serial)
}
