import SwiftUI

extension View {
    // Apply this to the label so the button also responds in the space around the text or icon.
    func fieldTapTarget(minWidth: CGFloat = 48) -> some View {
        frame(minWidth: minWidth, minHeight: 48).contentShape(Rectangle())
    }
}

extension Color {
    init(rgb: Int) {
        self.init(
            red: Double((rgb >> 16) & 255) / 255, green: Double((rgb >> 8) & 255) / 255,
            blue: Double(rgb & 255) / 255)
    }
    static let cobalt = Color(rgb: 0x193FCD)
    static let ink = Color(rgb: 0x101318)
    static let muted = Color(rgb: 0x404957)
    static let mist = Color(rgb: 0xF5F6F8)
    static let sunken = Color(rgb: 0xE9ECF0)
    static let sky = Color(rgb: 0xE7EEFF)
    static let onSecondary = Color(rgb: 0x173CC9)
    static let meterAmber = Color(rgb: 0xFFBB61)
    static let meterBlue = Color(rgb: 0x97B7FF)
    static let accentMint = Color(rgb: 0x91F5D0)
    static let navy = Color(rgb: 0x121929)
    static let safetySurface = Color(rgb: 0xFFF3CD)
    static let safetyText = Color(rgb: 0x451A03)
    static let dangerSurface = Color(rgb: 0xFFE8E6)
    static let danger = Color(rgb: 0x961D21)
    static let dangerOnNavy = Color(rgb: 0xFFACA8)
    static let strongBorder = Color(rgb: 0x707A8B)
}

func copy(_ value: String, _ color: Color = .muted, _ size: CGFloat = 16, _ bold: Bool = false) -> some View {
    Text(value).font(.custom(bold ? "Geist-SemiBold" : "Geist-Regular", size: size, relativeTo: .body))
        .tracking(-0.25).foregroundStyle(color).fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .opacity(value.isEmpty ? 0 : 1).frame(height: value.isEmpty ? 0 : nil)
}

func heading(_ text: String, _ size: CGFloat = 23, _ color: Color = .ink) -> some View {
    Text(text).font(.custom("Geist-SemiBold", size: size, relativeTo: .title2))
        .tracking(-size * 0.04).foregroundStyle(color).fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
}

func kicker(_ text: String, _ color: Color = .onSecondary) -> some View {
    Text(text.uppercased()).font(.custom("GeistMono-Medium", size: 12, relativeTo: .footnote))
        .tracking(0.6).foregroundStyle(color)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 1)
        .frame(maxWidth: .infinity, alignment: .leading)
}

func panel<Content: View>(_ color: Color = .mist, @ViewBuilder content: () -> Content) -> some View {
    VStack(alignment: .leading, spacing: 9, content: content).frame(maxWidth: .infinity, alignment: .leading)
        .padding(18).background(color, in: RoundedRectangle(cornerRadius: 20))
}

func toolbarIcon(_ name: String) -> some View {
    // Keep the symbol's preferred size until it would crowd the next
    // command. Only the artwork shrinks, never its target or the title.
    let symbol = Image(systemName: name)
    return ViewThatFits {
        symbol.fixedSize()
        symbol.resizable().scaledToFit()
    }
    .frame(width: 40, height: 40)
    .frame(width: 48, height: 48)
    .contentShape(Rectangle())
}

private struct ActionButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    @Environment(\.controlSize) private var size
    let primary: Bool
    let danger: Bool
    let compact: Bool

    func makeBody(configuration: Configuration) -> some View {
        let foreground: Color = primary || danger ? .white : .onSecondary
        let fill: Color = danger ? .danger : primary ? .cobalt : .sky
        return configuration.label
            .frame(minHeight: size == .large ? 60 : nil)
            .frame(maxWidth: .infinity, minHeight: compact ? 48 : primary || danger ? 60 : 50)
            .contentShape(Rectangle())
            .foregroundStyle(enabled ? foreground : .muted)
            .background(enabled ? fill : .sunken, in: RoundedRectangle(cornerRadius: 16))
            .overlay {
                if enabled && configuration.isPressed {
                    RoundedRectangle(cornerRadius: 13).strokeBorder(foreground, lineWidth: 2).padding(3)
                        .allowsHitTesting(false)
                }
            }
    }
}

func action(
    _ label: String, primary: Bool = true, symbol: String? = nil, danger: Bool = false,
    enabled: Bool = true, shortLabel: String? = nil, reference: String? = nil,
    validate: @escaping () -> Bool = { true },
    _ callback: @escaping () -> Void
) -> some View {
    Button {
        // Keep the current keyboard while a validation failure moves
        // focus. Resigning first makes iOS scroll back to the old field.
        guard validate() else { return }
        dismissKeyboard()
        callback()
    } label: {
        HStack(spacing: 9) {
            if let symbol { Image(systemName: symbol).accessibilityHidden(true) }
            let title = Text(shortLabel ?? label).font(.custom("Geist-SemiBold", size: 17))
                .fixedSize(horizontal: false, vertical: true).accessibilityLabel(label)
            if let reference {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 0) {
                        title
                        // The full destination is already in the button's accessibility value.
                        Text(" · " + reference)
                            .font(.custom("GeistMono-Medium", size: 14, relativeTo: .body))
                            .accessibilityHidden(true)
                    }.fixedSize(horizontal: true, vertical: false)
                    title
                }
            } else {
                title
            }
        }.padding(.horizontal, 12).padding(.vertical, shortLabel == nil ? 10 : 6)
    }.buttonStyle(ActionButtonStyle(primary: primary, danger: danger, compact: shortLabel != nil)).disabled(
        !enabled)
}

func link(
    _ title: String, _ icon: String? = nil, _ detail: String = "", danger: Bool = false, expanded: Bool? = nil,
    _ callback: @escaping () -> Void
) -> some View {
    Button(action: callback) {
        HStack(spacing: 12) {
            if let icon {
                Image(systemName: icon).foregroundStyle(danger ? Color.danger : .onSecondary).frame(
                    width: 42, height: 42
                )
                .background(danger ? Color.dangerSurface : .sky, in: Circle()).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 3) {
                copy(title, danger ? .danger : .ink, 17, true)
                if !detail.isEmpty { copy(detail, .muted, 14) }
            }
            Image(systemName: expanded.map { $0 ? "chevron.up" : "chevron.down" } ?? "chevron.right")
                .foregroundStyle(Color.muted)
                .accessibilityHidden(true)
        }.frame(maxWidth: .infinity, minHeight: 52).contentShape(Rectangle())
    }.buttonStyle(.plain).accessibilityLabel(title).accessibilityValue(
        [expanded.map { $0 ? CommonStrings.expanded : CommonStrings.collapsed } ?? "", detail].joinedNonEmpty())
}

func warning(_ message: String, danger: Bool = false) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 10) {
        // Leave room for long words at the largest text sizes. Only the
        // decorative symbol stops growing, never the warning itself.
        Image(systemName: "exclamationmark.triangle.fill")
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .accessibilityHidden(true)
        copy(message, danger ? .danger : .safetyText, 16, true)
    }.padding(14).foregroundStyle(danger ? Color.danger : .safetyText)
        .background(danger ? Color.dangerSurface : .safetySurface, in: RoundedRectangle(cornerRadius: 16))
}

func options(_ choices: [(String, String)], _ selection: String, _ set: @escaping (String) -> Void) -> some View {
    FieldChoices(choices: choices, selection: selection, select: set)
}

private struct FieldChoices: View {
    let choices: [(String, String)]
    let selection: String
    let select: (String) -> Void
    @ScaledMetric(relativeTo: .body) private var minimum: CGFloat = 135
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // Reserve the indicator in every option so a change never moves the next choice.
        let width: GridItem.Size = typeSize >= .xxLarge ? .flexible(minimum: 0) : .adaptive(minimum: minimum)
        LazyVGrid(columns: [GridItem(width, spacing: 8)], spacing: 8) {
            ForEach(choices.indices, id: \.self) { index in
                let (value, label) = choices[index]
                let active = selection == value
                Button {
                    select(value)
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: active ? "checkmark.circle.fill" : "circle")
                            .font(.system(size: 17, weight: .medium))
                            .frame(width: 18).accessibilityHidden(true)
                        Text(label).font(.custom("Geist-SemiBold", size: 15))
                            .fixedSize(horizontal: false, vertical: true)
                            .multilineTextAlignment(.leading)
                    }
                    .padding(.horizontal, 10).padding(.vertical, 9)
                    .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                    .foregroundStyle(active ? Color.white : .ink)
                    .background(active ? Color.cobalt : .mist, in: RoundedRectangle(cornerRadius: 14))
                    .contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityLabel(label).accessibilityAddTraits(active ? .isSelected : [])
            }
        }
    }
}

func dismissKeyboard() {
    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
}

struct Confirm: View {
    let text: String
    let detail: String
    let shortLabel: String?
    let danger: Bool
    let validate: () -> Bool
    let removalContext: String?
    let primary: Bool
    let confirm: () -> Void
    @State private var showing = false
    init(
        _ text: String, _ detail: String, danger: Bool = false, shortLabel: String? = nil,
        validate: @escaping () -> Bool = { true },
        removalContext: String? = nil, primary: Bool = true,
        _ confirm: @escaping () -> Void
    ) {
        self.validate = validate
        self.removalContext = removalContext
        self.primary = primary
        self.shortLabel = shortLabel
        self.text = text
        self.detail = detail
        self.danger = danger
        self.confirm = confirm
    }
    @ViewBuilder private var trigger: some View {
        if let removalContext {
            Button {
                guard validate() else { return }
                dismissKeyboard()
                showing = true
            } label: {
                Label(text, systemImage: "trash")
                    .font(.custom("Geist-SemiBold", size: 16))
                    .fixedSize(horizontal: false, vertical: true)
                    .foregroundStyle(Color.danger)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 48)
                    .contentShape(Rectangle())
            }.buttonStyle(.plain)
                .accessibilityLabel(text + ", " + removalContext.replacingOccurrences(of: "\n", with: ", "))
                .frame(maxWidth: .infinity, alignment: .trailing)
        } else if danger && !primary {
            Button {
                guard validate() else { return }
                dismissKeyboard()
                showing = true
            } label: {
                Text(text).font(.custom("Geist-SemiBold", size: 16))
                    .foregroundStyle(Color.danger).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 10).fieldTapTarget()
            }.buttonStyle(.plain).frame(maxWidth: .infinity, alignment: .trailing)
        } else {
            action(text, primary: primary, danger: danger, shortLabel: shortLabel, validate: validate) {
                showing = true
            }
        }
    }
    var body: some View {
        trigger.alert(text + "?", isPresented: $showing) {
            Button(text, role: danger ? .destructive : nil, action: confirm)
            Button(CommonStrings.goBack, role: .cancel) {}
        } message: {
            Text([removalContext ?? "", detail].joinedNonEmpty("\n\n"))
        }
    }
}

struct StudioPhoto: View {
    let column: Int
    let row: Int
    let height: CGFloat
    init(_ column: Int = 0, _ row: Int = 0, height: CGFloat = 190) {
        self.column = column
        self.row = row
        self.height = height
    }
    var body: some View {
        if let image = UIImage(named: "studio")?.cgImage,
            let crop = image.cropping(to: CGRect(x: column * 768 + 3, y: row * 512 + 3, width: 762, height: 506))
        {
            GeometryReader { proxy in
                Image(uiImage: UIImage(cgImage: crop)).resizable().scaledToFill()
                    .frame(width: proxy.size.width, height: height).clipShape(RoundedRectangle(cornerRadius: 22))
            }.frame(height: height).accessibilityHidden(true)
        }
    }
}

@MainActor func copyLocally(_ text: String) -> Bool {
    let board = UIPasteboard.general
    let before = board.changeCount
    board.setItems(
        [["public.utf8-plain-text": text]],
        options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(300)])
    return board.changeCount != before
}

struct CopyButton: View {
    let title: String
    let text: String
    @State private var copied = false
    init(_ title: String, _ text: String) {
        self.title = title
        self.text = text
    }
    var body: some View {
        action(copied ? CommonStrings.copied : title, primary: false, symbol: "doc.on.doc") {
            copied = copyLocally(text)
        }
    }
}
