import Foundation

func preferredUnit(_ unit:String,_ system:String) -> String {
    switch unit {
    case "degF","degC": return system == "metric" ? "degC" : "degF"
    case "kPa","psig": return system == "metric" ? "kPa" : "psig"
    case "Pa","inWC": return system == "metric" ? "Pa" : "inWC"
    default: return unit
    }
}

func convertReading(_ value:Double,_ from:String,_ to:String) -> Double? {
    guard value.isFinite else { return nil }
    if from == to { return value }
    switch (from,to) {
    case ("degF","degC"): return (value-32)*5/9
    case ("degC","degF"): return value*9/5+32
    case ("psig","kPa"): return value*6.894757293168
    case ("kPa","psig"): return value/6.894757293168
    case ("inWC","Pa"): return value*249.08891
    case ("Pa","inWC"): return value/249.08891
    default: return nil
    }
}

func formatReading(_ value:Double) -> String {
    guard value.isFinite else { return "—" }
    let rounded = (value*1000).rounded()/1000
    let result = rounded == 0 ? value : rounded
    return Decimal(string:String(result),locale:Locale(identifier:"en_US_POSIX")).map { NSDecimalNumber(decimal:$0).stringValue } ?? String(result)
}

func pressMeterKey(_ text:String,_ key:Character) -> String {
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

func adjustReading(_ text:String,_ direction:Int) -> String {
    let places = text.split(separator:".",omittingEmptySubsequences:false)
    let digits = places.count > 1 ? places[1].count : 0
    guard let scaled = Int64(text.replacingOccurrences(of:".",with:"")), text.filter(\.isNumber).count <= 15 else { return text }
    let next = scaled + Int64(direction)
    let absolute = String(abs(next))
    var value = String(repeating:"0", count:max(0,digits+1-absolute.count)) + absolute
    guard value.count <= 15 else { return text }
    if digits > 0 { value.insert(".",at:value.index(value.endIndex,offsetBy:-digits)) }
    return next < 0 ? "-" + value : value
}

struct MeterScale {
    let target:Double
    let tolerance:Double?
    let reading:Double?
    let outside:Bool
    private var offset:Double { tolerance ?? 0 }
    private var span:Double { max(offset*2,abs(target)*0.25,0.001) }
    var minimum:Double { min(0,target-offset-span*0.25,reading ?? target) }
    var maximum:Double { max(0,target+offset+span,reading ?? target) }
    func position(_ value:Double) -> Double { max(0,min(1,(value-minimum)/(maximum-minimum))) }
    func expected(_ label:String) -> String {
        formatReading(target) + (tolerance.map { " ± " + formatReading($0) } ?? "") + " " + label
    }
    func comparison(_ label:String) -> String {
        guard let reading, tolerance != nil else { return "" }
        guard outside else { return "Within range" }
        let difference = max(0,abs(reading-target)-offset)
        return formatReading(difference) + " " + label + (reading > target ? " above range" : " below range")
    }
}

/// Compare on the original scale. An offset, unlike a temperature, has no zero-point shift.
func meterScale(_ expected:Record,_ unit:String,_ reading:Double?) -> MeterScale? {
    let source = expected.str("unit")
    guard let original = expected.number("value")?.doubleValue,
        let target = convertReading(original,source,unit) else { return nil }
    let originalTolerance = expected.number("tolerance")?.doubleValue
    let tolerance = originalTolerance.flatMap { delta in convertReading(original+delta,source,unit).map { $0-target } }
    var outside = false
    if let reading, let measured = convertReading(reading,unit,source), let originalTolerance {
        outside = abs(measured-original) > originalTolerance + 1e-9
    }
    return MeterScale(target:target,tolerance:tolerance,reading:reading,outside:outside)
}
