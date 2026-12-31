import Darwin
import SwiftUI

extension MeterVerdict {
    var tint: Color {
        switch self {
        case .reference: return .meterBlue
        case .within: return .accentMint
        case .outside: return .meterAmber
        }
    }
}

struct ExpectedReading: View {
    let scale: MeterScale
    let unitLabel: String

    var body: some View {
        let label = kicker(VisitStrings.expected, .accentMint)
        let value = heading(scale.expected(unitLabel), 24, .white)
        return VStack(alignment: .leading, spacing: 6) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    label
                    value
                }.fixedSize(horizontal: true, vertical: false)
                VStack(alignment: .leading, spacing: 4) {
                    label
                    value
                }
            }
            ScaleMarks(scale: scale, dial: false)
        }.padding(.horizontal, 14).padding(.vertical, 10)
            .background(Color.navy, in: RoundedRectangle(cornerRadius: 16))
    }
}

struct ScaleMarks: View {
    let scale: MeterScale
    let dial: Bool

    var body: some View {
        Canvas { context, size in
            let low = scale.position(scale.target - (scale.tolerance ?? 0))
            let high = scale.position(scale.target + (scale.tolerance ?? 0))
            let center = CGPoint(x: size.width / 2, y: size.height - 5)
            func point(_ position: Double, _ inset: CGFloat) -> CGPoint {
                if !dial { return CGPoint(x: 5 + (size.width - 10) * CGFloat(position), y: inset) }
                let radians = Double.pi * (1 + position)
                let radius = center.y - 2 - inset
                let x = CGFloat(Darwin.cos(radians)) * radius
                let y = CGFloat(Darwin.sin(radians)) * radius
                return CGPoint(x: center.x + x, y: center.y + y)
            }
            func line(_ p1: CGPoint, _ p2: CGPoint, _ color: Color, _ width: CGFloat) {
                var line = Path()
                line.move(to: p1)
                line.addLine(to: p2)
                context.stroke(line, with: .color(color), style: StrokeStyle(lineWidth: width, lineCap: .round))
            }
            func dot(_ p: CGPoint, _ radius: CGFloat, _ color: Color) {
                let rect = CGRect(x: p.x - radius, y: p.y - radius, width: radius * 2, height: radius * 2)
                context.fill(Path(ellipseIn: rect), with: .color(color))
            }
            // Join the in-range ticks so narrow tolerances remain visible between ticks.
            if high > low {
                for segment in 0..<32 {
                    let a = low + (high - low) * Double(segment) / 32
                    let b = low + (high - low) * Double(segment + 1) / 32
                    line(point(a, 2), point(b, 2), .accentMint, 3)
                }
            }
            for tick in 0...50 {
                let index = Double(tick) / 50
                let inRange = scale.tolerance != nil && index >= low && index <= high
                let major = tick.isMultiple(of: 5)
                let color = inRange ? Color.accentMint : major ? .white : Color(rgb: 0x8190AA)
                line(point(index, 1), point(index, major || inRange ? 12 : 7), color, major || inRange ? 2 : 1)
            }
            let target = point(scale.position(scale.target), 16)
            // At the target's inset, leave two points between its edge and the needle.
            let clearOfNeedle =
                scale.reading.map { reading in
                    let marker = point(scale.position(reading), 16)
                    return hypot(marker.x - target.x, marker.y - target.y) >= (dial ? 8 : 10)
                } ?? true
            if clearOfNeedle { dot(target, 3, scale.tolerance == nil ? .meterBlue : .accentMint) }
            if let reading = scale.reading {
                let index = scale.position(reading)
                let color = scale.verdict.tint
                let base = dial ? center : point(index, size.height - 5)
                // Separate the needle from a matching tick or band.
                let tip = point(index, 3)
                line(base, tip, .navy, 6)
                dot(base, 5, .navy)
                line(base, tip, color, 3)
                dot(base, 4, color)
                dot(base, 1.5, .navy)
            }
        }.frame(height: dial ? 80 : 21).accessibilityHidden(true)
    }
}

struct ReadingInstrument: View {
    let m: FieldModel
    let card: Record
    @Environment(\.dynamicTypeSize) private var size
    @State private var help = false

    private var expected: Record { card.obj("expected") }
    private var source: String { expected.str("unit") }
    private var preferred: String { preferredUnit(source, m.company.str("unit_system")) }
    private var unit: String { m.field("unit").fallback(preferred) }
    private var compatible: [String] { meterUnits(source, m.specs) }
    private var raw: String { m.field("reading") }
    private var compact: Bool { UIScreen.main.bounds.height < 775 || size > .xLarge }
    private var short: Bool { UIScreen.main.bounds.height < 620 }

    var body: some View {
        let visibleUnit = unit
        if compatible.contains(visibleUnit), let spec = m.specs[visibleUnit] {
            let number = spec.parse(raw)
            let unusual = number.map(spec.unusual) ?? false
            let correction = spec.meterCorrection(raw, number)
            display(spec, number, correction)
            if help {
                action(ReadingStrings.keypad, primary: false) { help = false }
                ForEach(card.strings("safety"), id: \.self) { warning($0) }
                heading(card.str("title"))
                copy(card.str("instruction"), .ink, 17)
                ForEach(card.rows("citations").indices, id: \.self) { index in
                    let ref = card.rows("citations")[index]
                    link(ref.str("label"), "book", ref.str("claim")) {
                        m.go(ref.str("source") == "page" ? .document : .report, ref.id)
                    }
                }
            } else {
                controls(spec, visibleUnit)
                keypad(visibleUnit)
                if unusual {
                    warning(ReadingStrings.unusual)
                } else if let correction {
                    warning(correction.explanation, danger: true)
                }
                if !m.draftWriteFailed { submit(spec, number, unusual) }
            }
        } else {
            warning(ReadingStrings.unavailable, danger: true)
        }
    }

    private func display(_ spec: UnitSpec, _ number: Double?, _ correction: MeterCorrection?) -> some View {
        VStack(alignment: .leading, spacing: compact ? 1 : 5) {
            HStack {
                Text(card.str("title")).font(.custom("Geist-SemiBold", size: short ? 13 : 15))
                    .lineLimit(1).minimumScaleFactor(0.8).foregroundStyle(Color.sky).accessibilityAddTraits(
                        .isHeader)
                Spacer(minLength: 0)
                Text(spec.label).font(.custom("Geist-SemiBold", size: short ? 14 : 17))
                    .foregroundStyle(Color.accentMint).fixedSize()
            }
            // The signed value, decimal point and first extra digit get the whole row.
            Text(raw.fallback("—")).font(.custom("Geist-SemiBold", size: short ? 29 : 34)).monospacedDigit()
                .lineLimit(1).minimumScaleFactor(0.35).foregroundStyle(.white)
                .frame(maxWidth: .infinity, alignment: .leading)
                .frame(height: short ? 36 : size > .xLarge ? 58 : compact ? 44 : 48)
                .accessibilityLabel(raw.isEmpty ? ReadingStrings.empty : raw + " " + spec.label)
            if let scale = meterScale(expected, unit, number) {
                ScaleMarks(scale: scale, dial: !compact)
                rangeDisplay(scale, spec.label, correction)
            }
        }.dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .padding(.horizontal, 13).padding(.vertical, short ? 4 : compact ? 6 : 12)
            .background(Color.navy, in: RoundedRectangle(cornerRadius: 16))
    }

    @ViewBuilder private func rangeDisplay(_ scale: MeterScale, _ label: String, _ correction: MeterCorrection?)
        -> some View
    {
        let range = ReadingStrings.expected(scale.expected(label))
        let comparison =
            correction?.hint
            ?? (scale.tolerance == nil && scale.reading != nil ? ReadingStrings.reference : scale.comparison(label))
        let color: Color = correction != nil ? .dangerOnNavy : scale.verdict.tint
        // The same target can be much longer after conversion. Reserve a separate
        // verdict row in every unit so changing units cannot push the keys down.
        let tight = compact && !help && size <= .xLarge
        copy(range, .sky, tight ? 13 : 15)
        if help {
            copy(comparison, color, 16, true)
        } else {
            let full = comparison.fallback(ReadingStrings.enter)
            let above = (scale.reading ?? scale.target) > scale.target
            let status = above ? ReadingStrings.above : ReadingStrings.below
            let brief = above ? ReadingStrings.high : ReadingStrings.low
            ZStack(alignment: .leading) {
                Text(ReadingStrings.within).hidden()
                ViewThatFits(in: .horizontal) {
                    Text(full).fixedSize()
                    Text(scale.outside ? status : full).fixedSize()
                    Text(scale.outside ? brief : full).lineLimit(1).minimumScaleFactor(0.8)
                }
            }.font(.custom("Geist-SemiBold", size: tight ? 13 : 16))
                .foregroundStyle(color)
                .accessibilityElement(children: .ignore).accessibilityLabel(full)
        }
    }

    private var units: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 4) {
                ForEach(compatible, id: \.self) { key in
                    Button {
                        m.set("unit", key)
                    } label: {
                        Text(m.specs[key]?.label ?? key).font(.custom("Geist-SemiBold", size: 15))
                            .padding(.horizontal, 8).frame(minWidth: 48, minHeight: 48)
                            .foregroundStyle(unit == key ? Color.white : .ink)
                            .background(unit == key ? Color.cobalt : .mist, in: Capsule())
                    }.buttonStyle(.plain).accessibilityAddTraits(unit == key ? .isSelected : [])
                }
            }.fixedSize()
            Menu {
                ForEach(compatible, id: \.self) { key in
                    Button(m.specs[key]?.label ?? key) { m.set("unit", key) }
                }
            } label: {
                HStack(spacing: 3) {
                    Text(m.specs[unit]?.label ?? unit).font(.custom("Geist-SemiBold", size: 15))
                        .lineLimit(1).minimumScaleFactor(0.8)
                    Image(systemName: "chevron.down").font(.caption)
                }.padding(.horizontal, 6).frame(minWidth: 48, minHeight: 48)
                    .foregroundStyle(.white).background(Color.cobalt, in: Capsule())
            }.accessibilityLabel(ReadingStrings.changeUnit).accessibilityValue(m.specs[unit]?.label ?? unit)
        }
    }

    private func controls(_ spec: UnitSpec, _ visibleUnit: String) -> some View {
        HStack(spacing: 0) {
            if compatible.count > 1 { units } else { copy(m.specs[unit]?.label ?? unit, .cobalt, 16, true) }
            Spacer(minLength: 0)
            ForEach([-1, 1], id: \.self) { direction in
                let enabled = adjustReading(raw, direction, visibleUnit, spec) != nil
                Button {
                    guard unit == visibleUnit, let next = adjustReading(raw, direction, visibleUnit, spec) else {
                        return
                    }
                    changeValue(next, visibleUnit)
                } label: {
                    Image(systemName: direction < 0 ? "minus" : "plus").frame(width: 48, height: 48).contentShape(
                        Rectangle())
                }.accessibilityLabel(direction < 0 ? ReadingStrings.decrease : ReadingStrings.increase).disabled(
                    !enabled)
            }
            Button {
                help = true
            } label: {
                Image(systemName: "info.circle").frame(width: 48, height: 48).contentShape(Rectangle())
            }
            .accessibilityLabel(ReadingStrings.help)
            Button {
                changeValue(String(raw.dropLast()), visibleUnit)
            } label: {
                Image(systemName: "delete.left").frame(width: 48, height: 48).contentShape(Rectangle())
            }.accessibilityLabel(ReadingStrings.delete).disabled(raw.isEmpty)
        }.dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private func keypad(_ visibleUnit: String) -> some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 3), spacing: compact ? 3 : 5)
        {
            ForEach(Array("123456789±0."), id: \.self) { digit in
                Button {
                    changeValue(pressMeterKey(raw, digit), visibleUnit)
                } label: {
                    Text(String(digit)).font(.custom("Geist-SemiBold", size: 23)).foregroundStyle(Color.ink)
                        .frame(maxWidth: .infinity, minHeight: 64).background(
                            Color.mist, in: RoundedRectangle(cornerRadius: 14))
                }.buttonStyle(.plain).accessibilityLabel(
                    digit == "±" ? ReadingStrings.sign : digit == "." ? ReadingStrings.decimal : String(digit))
            }
        }.dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private func changeValue(_ text: String, _ visibleUnit: String) {
        // Store the displayed default once. A faster unit tap may already have selected another.
        if !text.isEmpty && m.field("unit").isEmpty { m.set("unit", visibleUnit) }
        m.set("reading", text)
        UISelectionFeedbackGenerator().selectionChanged()
    }

    @ViewBuilder private func submit(_ spec: UnitSpec, _ number: Double?, _ unusual: Bool) -> some View {
        let displayed = raw
        let visibleUnit = unit
        let save = {
            guard !m.draftWriteFailed, let number, raw == displayed, visibleUnit == unit else { return }
            let quantity: Record = ["unit": unit, "value": number]
            let payload: Record = [
                "for_card_seq": m.route.version, "quantity": quantity, "confirmed_out_of_range": unusual,
            ]
            m.submit(event(m.route.id, "reading", payload), Route(.visit, m.route.id, m.route.context))
        }
        if unusual {
            Confirm(ReadingStrings.unusualTitle, ReadingStrings.unusualQuestion(displayed, spec.label), save)
                .id(displayed + visibleUnit)
        } else {
            action(ReadingStrings.save, enabled: number != nil, save)
                .accessibilityHint(displayed.isEmpty ? "" : displayed + " " + spec.label)
        }
    }
}
