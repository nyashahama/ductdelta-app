import Foundation

// A common zero and extent make the bars comparable. A range crossing
// zero needs a signed scale even if both observations are positive.
struct RepairAxis {
    private let maximum: Double
    let origin: Double
    private let limits: ClosedRange<Double>?

    init(_ before: Double, _ after: Double?, _ range: MeterScale?) {
        let delta = range?.tolerance ?? 0
        if let target = range?.target, delta >= 0, (abs(target) + delta).isFinite {
            limits = (target - delta)...(target + delta)
        } else {
            limits = nil
        }
        maximum = max(
            abs(before), abs(after ?? 0), abs(limits?.lowerBound ?? 0), abs(limits?.upperBound ?? 0), 0.001)
        origin = min(before, after ?? 0, limits?.lowerBound ?? 0) < 0 ? 0.5 : 0
    }

    func position(_ value: Double) -> Double {
        origin + (value / maximum) * (1 - origin)
    }

    var reference: ClosedRange<Double>? {
        limits.map { position($0.lowerBound)...position($0.upperBound) }
    }
}
