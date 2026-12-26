import SwiftUI
import Darwin

private struct ScaleMarks: View {
    let scale: MeterScale
    let dial: Bool

    var body: some View {
        Canvas { context,size in
            let low = scale.position(scale.target-(scale.tolerance ?? 0))
            let high = scale.position(scale.target+(scale.tolerance ?? 0))
            let center = CGPoint(x:size.width/2,y:size.height-5)
            func point(_ position:Double,_ inset:CGFloat) -> CGPoint {
                if !dial { return CGPoint(x:5+(size.width-10)*CGFloat(position),y:inset) }
                let radians = Double.pi*(1+position)
                let radius = center.y-2-inset
                let x = CGFloat(Darwin.cos(radians)) * radius
                let y = CGFloat(Darwin.sin(radians)) * radius
                return CGPoint(x:center.x+x,y:center.y+y)
            }
            func line(_ p1:CGPoint,_ p2:CGPoint,_ color:Color,_ width:CGFloat) {
                var line = Path()
                line.move(to:p1)
                line.addLine(to:p2)
                context.stroke(line,with:.color(color),style:StrokeStyle(lineWidth:width,lineCap:.round))
            }
            func dot(_ p:CGPoint,_ radius:CGFloat,_ color:Color) {
                let rect = CGRect(x:p.x-radius,y:p.y-radius,width:radius*2,height:radius*2)
                context.fill(Path(ellipseIn:rect),with:.color(color))
            }
            for tick in 0...50 {
                let index = Double(tick)/50
                let inRange = index >= low && index <= high
                let major = tick.isMultiple(of:5)
                let color = inRange ? Color.accentMint : major ? .white : Color(rgb:0x8190AA)
                line(point(index,1),point(index,major || inRange ? 12 : 7),color,major || inRange ? 2 : 1)
            }
            dot(point(scale.position(scale.target),16),3,.accentMint)
            if let reading = scale.reading {
                let index = scale.position(reading)
                let color = scale.outside ? Color(rgb:0xFFBB61) : Color(rgb:0x97B7FF)
                let base = dial ? center : point(index,size.height-2)
                line(base,point(index,2),color,3)
                dot(base,4,color)
            }
        }.frame(height:dial ? 80 : 21).accessibilityHidden(true)
    }
}

struct ReadingInstrument: View {
    let m: FieldModel
    let card: Record
    @Environment(\.dynamicTypeSize) private var size
    @State private var help = false

    private var expected:Record { card.obj("expected") }
    private var source:String { expected.str("unit") }
    private var preferred:String { preferredUnit(source,m.company.str("unit_system")) }
    private var unit:String { m.field("unit").fallback(preferred) }
    private var compatible:[String:UnitSpec] { m.specs.filter { $0.value.dimension == m.specs[source]?.dimension } }
    private var raw:String { m.field("reading") }
    private var compact:Bool { UIScreen.main.bounds.height < 775 || size > .xLarge }

    var body: some View {
        if help {
            action("Return to keypad",primary:false) { help = false }
            ForEach(card.strings("safety"),id:\.self) { warning($0) }
            heading(card.str("title"))
            copy(card.str("instruction"),.ink,17)
            ForEach(card.rows("citations").indices,id:\.self) { index in
                let ref = card.rows("citations")[index]
                link(ref.str("label"),"book",ref.str("claim")) {
                    m.go(ref.str("source") == "page" ? .document : .report,ref.id)
                }
            }
        } else if let spec = compatible[unit] {
            let number = spec.parse(raw)
            let unusual = number.map(spec.unusual) ?? false
            display(spec,number)
            controls(number)
            keypad
            if unusual { warning("Outside the usual range. Check the meter and unit.") }
            else if raw.filter(\.isNumber).count > 15 { warning("Use at most 15 digits. Delete the extra digit before saving.",danger:true) }
            else if !raw.isEmpty && raw != "-" && number == nil { warning("Check the value and unit.",danger:true) }
            submit(spec,number,unusual)
            copy(card.str("title"),.muted,15)
        } else { warning("The expected unit is unavailable. Return to the visit and check the step.",danger:true) }
    }

    private func display(_ spec:UnitSpec,_ number:Double?) -> some View {
        VStack(alignment:.leading,spacing:5) {
            HStack {
                Text(raw.fallback("—")).font(.custom("Geist-SemiBold",size:34)).monospacedDigit()
                    .lineLimit(1).minimumScaleFactor(0.42).foregroundStyle(.white)
                    .frame(maxWidth:.infinity,alignment:.leading)
                Text(spec.label).font(.custom("Geist-SemiBold",size:17)).foregroundStyle(Color.accentMint)
                Button { changeValue(String(raw.dropLast())) } label: {
                    Image(systemName:"delete.left").frame(width:48,height:48).foregroundStyle(.white)
                }.accessibilityLabel("Delete last digit")
            }
            if let scale = meterScale(expected,unit,number) {
                ScaleMarks(scale:scale,dial:!compact)
                let comparison = scale.comparison(spec.label)
                let range = "Expected " + scale.expected(spec.label)
                if compact {
                    copy([range,comparison].joinedNonEmpty(),.white,13,true)
                } else {
                    copy(range,.sky,15)
                    copy(comparison.fallback("Enter the meter value"),scale.outside ? Color(rgb:0xFFCE88) : .accentMint,16,true)
                }
            }
        }.padding(.horizontal,13).padding(.vertical,compact ? 6 : 12).background(Color.navy,in:RoundedRectangle(cornerRadius:16))
    }

    private func controls(_ number:Double?) -> some View {
        HStack(spacing:2) {
            if compatible.count > 1 {
                ForEach(compatible.keys.sorted(),id:\.self) { key in
                    Button { m.set("unit",key) } label: {
                        Text(compatible[key]?.label ?? key).font(.custom("Geist-SemiBold",size:15))
                            .frame(minWidth:48,minHeight:48).padding(.horizontal,2)
                            .foregroundStyle(unit == key ? Color.white : .ink)
                            .background(unit == key ? Color.cobalt : .mist,in:Capsule())
                    }.buttonStyle(.plain).accessibilityAddTraits(unit == key ? .isSelected : [])
                }
            } else { copy(compatible[unit]?.label ?? unit,.cobalt,16,true) }
            Spacer(minLength:0)
            ForEach([-1,1],id:\.self) { direction in
                Button { changeValue(adjustReading(raw,direction)) } label: {
                    Image(systemName:direction < 0 ? "minus" : "plus").frame(width:46,height:48)
                }.accessibilityLabel(direction < 0 ? "Decrease reading" : "Increase reading").disabled(number == nil)
            }
            Button { help = true } label: { Image(systemName:"info.circle").frame(width:46,height:48) }
                .accessibilityLabel("Step help")
        }
    }

    private var keypad:some View {
        LazyVGrid(columns:Array(repeating:GridItem(.flexible(),spacing:6),count:3),spacing:5) {
            ForEach(Array("123456789±0."),id:\.self) { digit in
                Button { changeValue(pressMeterKey(raw,digit)) } label: {
                    Text(String(digit)).font(.custom("Geist-SemiBold",size:23)).foregroundStyle(Color.ink)
                        .frame(maxWidth:.infinity,minHeight:compact ? 48 : 58).background(Color.mist,in:RoundedRectangle(cornerRadius:14))
                }.buttonStyle(.plain).accessibilityLabel(digit == "±" ? "Change sign" : digit == "." ? "Decimal point" : String(digit))
            }
        }
    }

    private func changeValue(_ text:String) {
        m.set("reading",text)
        UISelectionFeedbackGenerator().selectionChanged()
    }

    @ViewBuilder private func submit(_ spec:UnitSpec,_ number:Double?,_ unusual:Bool) -> some View {
        let displayed = raw, visibleUnit = unit
        let save = {
            guard let number, raw == displayed, visibleUnit == unit else { return }
            let quantity: Record = ["unit":unit,"value":number]
            let payload:Record = ["for_card_seq":m.route.version,"quantity":quantity,"confirmed_out_of_range":unusual]
            m.submit(event(m.route.id,"reading",payload),Route(.visit,m.route.id,m.route.context))
        }
        if unusual {
            Confirm("Confirm unusual reading","Record \(displayed) \(spec.label) outside the usual range?",save).id(displayed+visibleUnit)
        } else { action("Save reading",enabled:number != nil,save) }
    }
}
