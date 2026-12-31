import Foundation

// Entry and correction share one stable order for the unit controls.
func meterUnits(_ source: String, _ specs: [String: UnitSpec]) -> [String] {
    guard let dimension = specs[source]?.dimension, !dimension.trimmed.isEmpty else { return [] }
    return specs.filter { $0.value.dimension == dimension }.keys.sorted()
}

func preferredUnit(_ unit: String, _ system: String) -> String {
    switch unit {
    case "degF", "degC": return system == "metric" ? "degC" : "degF"
    case "kPa", "psig": return system == "metric" ? "kPa" : "psig"
    case "Pa", "inWC": return system == "metric" ? "Pa" : "inWC"
    default: return unit
    }
}

func convertReading(_ value: Double, _ from: String, _ to: String) -> Double? {
    guard value.isFinite else { return nil }
    if from == to { return value }
    switch (from, to) {
    case ("degF", "degC"): return (value - 32) * 5 / 9
    case ("degC", "degF"): return value * 9 / 5 + 32
    case ("psig", "kPa"): return value * 6.894757293168
    case ("kPa", "psig"): return value / 6.894757293168
    case ("inWC", "Pa"): return value * 249.08891
    case ("Pa", "inWC"): return value / 249.08891
    default: return nil
    }
}

func formatReading(_ value: Double) -> String {
    guard value.isFinite else { return "—" }
    // Round decimal ties consistently, including 0.5005 whose binary product falls just below 500.5.
    let text = String(value)
    guard var input = Decimal(string: text, locale: Locale(identifier: "en_US_POSIX")) else { return text }
    var rounded = Decimal()
    NSDecimalRound(&rounded, &input, 3, .plain)
    return NSDecimalNumber(decimal: rounded == 0 ? input : rounded).stringValue
}

struct MeterCorrection: Equatable {
    let hint: String
    let explanation: String
}

extension UnitSpec {
    func meterCorrection(_ raw: String, _ value: Double?) -> MeterCorrection? {
        guard value == nil, !raw.isEmpty, raw != "-" else { return nil }
        return invalidEntry(raw)
    }

    // Called after parse rejects an entry. An unusual but valid value has its own confirmation.
    func invalidEntry(_ raw: String) -> MeterCorrection {
        if raw.filter(\.isNumber).count > 15 {
            return MeterCorrection(hint: ReadingStrings.deleteExtra, explanation: ReadingStrings.digitLimit)
        }
        let message =
            decimalValue(raw) == nil
            ? ReadingStrings.decimalFormat
            : ReadingStrings.entryLimits(formatReading(hard[0]), formatReading(hard[1]), label)
        return MeterCorrection(hint: ReadingStrings.checkValue, explanation: message)
    }
}

func pressMeterKey(_ text: String, _ key: Character) -> String {
    switch key {
    case "±": return text.hasPrefix("-") ? String(text.dropFirst()) : "-" + text
    case ".":
        if text.contains(".") { return text }
        return text == "" || text == "-" ? text + "0." : text + "."
    case "0"..."9":
        guard text.filter(\.isNumber).count <= 15 else { return text }
        return (text == "0" || text == "-0" ? String(text.dropLast()) : text) + String(key)
    default: return text
    }
}

/// Return nil when a full dial step would leave the meter's usable range.
func adjustReading(_ text: String, _ direction: Int, _ unit: String, _ spec: UnitSpec) -> String? {
    guard direction == -1 || direction == 1, spec.parse(text) != nil else { return nil }
    // Scale both operands to the finer precision. The keypad allows at most
    // 15 digits, so even padding a whole number to hundredths fits in Int64.
    let input = text.replacingOccurrences(of: ",", with: ".")
    let places = input.split(separator: ".", omittingEmptySubsequences: false)
    let entered = places.count > 1 ? places[1].count : 0
    let stepDigits = unit == "inWC" ? 2 : 0
    let digits = max(entered, stepDigits)
    let padded = input.replacingOccurrences(of: ".", with: "") + String(repeating: "0", count: digits - entered)
    guard let scaled = Int64(padded) else { return nil }
    var step: Int64 = unit == "Pa" ? 5 : 1
    for _ in stepDigits..<digits { step *= 10 }
    let next = scaled + Int64(direction) * step
    let absolute = String(abs(next))
    var value = String(repeating: "0", count: max(0, digits + 1 - absolute.count)) + absolute
    if digits > 0 { value.insert(".", at: value.index(value.endIndex, offsetBy: -digits)) }
    if next < 0 { value = "-" + value }
    return spec.parse(value) == nil ? nil : value
}

enum MeterVerdict { case reference, within, outside }

struct MeterScale {
    var verdict: MeterVerdict {
        guard reading != nil, tolerance != nil else { return .reference }
        return outside ? .outside : .within
    }

    let target: Double
    let tolerance: Double?
    let reading: Double?
    let outside: Bool
    private var offset: Double { tolerance ?? 0 }
    private var span: Double { max(offset * 2, abs(target) * 0.25, 0.001) }
    var minimum: Double { min(0, target - offset - span * 0.25, reading ?? target) }
    var maximum: Double { max(0, target + offset + span, reading ?? target) }
    func position(_ value: Double) -> Double { max(0, min(1, (value - minimum) / (maximum - minimum))) }
    func expected(_ label: String) -> String {
        formatReading(target) + (tolerance.map { " ± " + formatReading($0) } ?? "") + " " + label
    }
    func comparison(_ label: String) -> String {
        guard let reading, tolerance != nil else { return "" }
        guard outside else { return ReadingStrings.within }
        let difference = max(0, abs(reading - target) - offset)
        let amount = difference < 0.0005 ? ReadingStrings.tiny : formatReading(difference)
        return reading > target
            ? ReadingStrings.aboveRange(amount, label) : ReadingStrings.belowRange(amount, label)
    }
}

// Binary subtraction can move a reading across either end of a narrow band.
// Compare the same decimal values as the server, before display rounding.
private func outsideTolerance(_ reading: Double, _ target: Double, _ tolerance: Double) -> Bool {
    func decimal(_ value: Double) -> Decimal? {
        Decimal(string: String(value), locale: Locale(identifier: "en_US_POSIX"))
    }
    guard let measured = decimal(reading), let expected = decimal(target), let limit = decimal(tolerance) else {
        // Decimal has a smaller exponent range than Double.
        return abs(reading - target) > tolerance + 1e-9
    }
    let allowance = Decimal(sign: .plus, exponent: -9, significand: 1)
    return abs(measured - expected) > limit + allowance
}

/// Compare on the original scale. An offset, unlike a temperature, has no zero-point shift.
func meterScale(_ expected: Record, _ unit: String, _ reading: Double?) -> MeterScale? {
    let source = expected.str("unit")
    guard let original = expected.number("value")?.doubleValue,
        let target = convertReading(original, source, unit)
    else { return nil }
    let originalTolerance = expected.number("tolerance")?.doubleValue
    if expected["tolerance"] != nil {
        guard let originalTolerance, originalTolerance.isFinite, originalTolerance >= 0 else { return nil }
    }
    // Adding a narrow tolerance to a large target can erase it before subtraction.
    let tolerance = originalTolerance.flatMap { delta -> Double? in
        switch (source, unit) {
        case ("degF", "degC"): return delta * 5 / 9
        case ("degC", "degF"): return delta * 9 / 5
        default: return convertReading(delta, source, unit)
        }
    }
    var outside = false
    if let reading, let measured = convertReading(reading, unit, source), let originalTolerance {
        outside = outsideTolerance(measured, original, originalTolerance)
    }
    let scale = MeterScale(target: target, tolerance: tolerance, reading: reading, outside: outside)
    // A finite offset can still overflow when converted or expanded into a dial.
    guard (scale.maximum - scale.minimum).isFinite, reading?.isFinite != false else { return nil }
    return scale
}
