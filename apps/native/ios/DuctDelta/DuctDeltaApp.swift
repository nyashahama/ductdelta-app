import SwiftUI

@main
struct DuctDeltaApp: App {
    @State private var model: FieldModel

    init() {
        Task.detached(priority: .utility) {
            VoiceScratch.current.clean(in: FileManager.default.temporaryDirectory)
        }
        let configured = Bundle.main.object(forInfoDictionaryKey: "DuctDeltaOrigin") as? String ?? ""
        #if DEBUG
        let origin = canonicalOrigin(configured.fallback("http://127.0.0.1:8787"), debug: true) ?? ""
        let debug = true
        #else
        let origin = canonicalOrigin(configured, debug: false) ?? ""
        let debug = false
        #endif
        let api = API(origin: origin, debug: debug)
        let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
        let workspace = Workspace(
            origin: origin, api: api, storage: PrivateStorage(), earlier: documents.map(EarlierDatabase.init))
        let url = Bundle.main.url(forResource: "units", withExtension: "json")
        let specs =
            url.flatMap { try? JSONDecoder().decode([String: UnitSpec].self, from: Data(contentsOf: $0)) } ?? [:]
        _model = State(initialValue: FieldModel(workspace: workspace, specs: specs))
    }

    var body: some Scene {
        WindowGroup {
            FieldScreen(m: model).tint(.cobalt).preferredColorScheme(.light)
                .onOpenURL { url in
                    #if DEBUG
                    model.receiveLink(url.absoluteString, scheme: "ductdelta-preview")
                    #else
                    model.receiveLink(url.absoluteString, scheme: "ductdelta")
                    #endif
                }
        }
    }
}

struct FieldScreen: View {
    let m: FieldModel
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) var textSize
    @Environment(\.openURL) var openURL
    @FocusState var focus: String?
    @ScaledMetric(relativeTo: .body) private var fieldSize: CGFloat = 17
    @State private var reportHeight: CGFloat = 0
    @State private var coveredCorrection: String?
    @State private var warningHeights = [String: CGFloat]()
    private var isReport: Bool { route.page == .repair || route.page == .edit }
    private var focusTarget: String {
        guard let focus else { return "" }
        guard isReport else { return focus }
        return [route.draft, focus, String(Int(reportHeight)), String(Int(warningHeights[focus] ?? 0))].joined(
            separator: "|")
    }
    @State private var signInHelp = false
    @State var showSkip = false
    @State var showCauses = false
    @State var gallery: PhotoGallery?
    @State var issueImage = 0
    var route: Route { m.route }
    var data: Record { m.record }
    private var visibleCheck: Int {
        guard route.page == .visit else { return 0 }
        return currentCard(workspace.displayVisit(data))?.int("seq") ?? 0
    }
    var workspace: Workspace { m.workspace }
    var field: (String) -> String { m.field }
    var set: (String, String) -> Void { m.set }
    var nested: Bool { m.canBack || ![Page.day, .library, .profile].contains(route.page) }
    private var showsTabs: Bool { m.signedIn && !nested && !workspace.updateRequired }
    private var dayWatch: Int? { showsTabs && phase == .active ? m.dayGeneration : nil }
    private var tabs: [(Page, String)] {
        [(.day, "calendar"), (.library, "book"), (.profile, "person"), (.new, "plus")]
    }

    var body: some View {
        let _ = m.revision
        GeometryReader { geometry in
            let inList = showsTabs && focus == nil && scrollDayShortcut(route.page, geometry.size.height, fieldSize)
            VStack(spacing: 0) {
                if m.signedIn && !workspace.updateRequired { topBar }
                if m.checkingPlan { copy("Checking the office plan…", .muted, 15) }
                if m.busy && (!m.opening || workspace.updateRequired) {
                    ProgressView().controlSize(.small).accessibilityLabel("Loading")
                }
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(
                            alignment: .leading,
                            spacing: !m.signedIn && focus != nil
                                ? 8 : route.page == .reading ? 7 : geometry.size.width < 360 ? 12 : 16
                        ) {
                            Color.clear.frame(height: 0).id("start")
                            if !m.error.isEmpty && !(workspace.updateRequired && m.error == refusal(426, [:]))
                                && (m.signedIn || m.locked || workspace.updateRequired || workspace.origin.isEmpty)
                            {
                                warning(m.error, danger: true)
                            }
                            if !workspace.updateRequired && !m.notice.isEmpty
                                && !(route.page == .visit && m.notice == "Saved")
                            {
                                panel(.sky) { copy(m.notice, .onSecondary, 15, true) }
                            }
                            if workspace.origin.isEmpty {
                                heading("Setup incomplete")
                                copy(
                                    "This build needs a valid DuctDelta server address. Contact your administrator."
                                )
                            } else if workspace.updateRequired {
                                updateGate()
                            } else if m.opening {
                                VStack(spacing: 18) {
                                    logo
                                    ProgressView().accessibilityHidden(true)
                                    Text("Checking access and saved work…")
                                        .font(.custom("Geist-Regular", size: 16, relativeTo: .body))
                                        .foregroundStyle(Color.muted).multilineTextAlignment(.center)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                                .frame(maxWidth: .infinity, minHeight: geometry.size.height * 0.72)
                            } else if m.locked {
                                action("Retry") { m.start() }
                            } else if !m.signedIn {
                                login(geometry.size.height)
                            } else {
                                if inList { DayDock(model: m, inList: true) }
                                content.id(route)
                            }
                        }.padding(
                            .horizontal,
                            !m.signedIn && (textSize >= .xxLarge || geometry.size.width < 360)
                                ? 10 : geometry.size.width < 360 ? 14 : 20
                        )
                        .padding(.bottom, 24).frame(maxWidth: 680)
                    }.scrollDismissesKeyboard(.interactively)
                        .onGeometryChange(for: CGFloat.self) {
                            $0.size.height
                        } action: { height in
                            reportHeight = height
                        }
                        .onChange(of: route.page == .start ? issuePhotos(m.fields).count : 0) { old, count in
                            guard count > old else { return }
                            issueImage = count - 1
                            proxy.scrollTo("issue-photos", anchor: .center)
                        }
                        .onChange(of: route.page == .new && field("siteMode") == "find") { _, searching in
                            guard route.page == .new else { return }
                            focus = nil
                            if searching { proxy.scrollTo("start", anchor: .top) }
                        }
                        .onChange(of: m.devices.review) { _, _ in proxy.scrollTo("start", anchor: .top) }
                        .onChange(of: m.error) { _, value in
                            if route.canReviewFailedDraft && m.draftWriteFailed && focus != nil { return }
                            if !value.isEmpty && m.focusRequest.isEmpty { proxy.scrollTo("start", anchor: .top) }
                        }
                        .onChange(of: m.notice) { _, value in
                            if !value.isEmpty { proxy.scrollTo("start", anchor: .top) }
                        }
                        .onChange(of: m.editFailure) { _, value in
                            if !value.isEmpty {
                                focus = nil
                                proxy.scrollTo("start", anchor: .top)
                            }
                        }
                        .onChange(of: visibleCheck) { _, check in
                            guard check > 0 else { return }
                            focus = nil
                            showSkip = false
                            showCauses = false
                            proxy.scrollTo("start", anchor: .top)
                        }
                        .onChange(of: route) { _, _ in
                            focus = nil
                            showSkip = false
                            showCauses = false
                            gallery = nil
                            issueImage = 0
                            proxy.scrollTo("start", anchor: .top)
                        }
                        .onChange(of: m.signedIn) { _, _ in proxy.scrollTo("start", anchor: .top) }
                        .onPreferenceChange(ManualRowTarget.self) { target in
                            guard let target else { return }
                            // Wait until the route's initial scroll has completed.
                            Task { @MainActor in
                                guard m.route.page == .library, m.field("manualResult") == target.key else {
                                    return
                                }
                                proxy.scrollTo(target.index, anchor: .center)
                                m.set("manualResult", "")
                            }
                        }
                        .task(id: [Page.find, .history].contains(route.page) ? m.lookup : nil) {
                            guard [Page.find, .history].contains(route.page) else { return }
                            let query = m.lookup
                            proxy.scrollTo("start", anchor: .top)
                            await m.findJobs(query)
                        }
                        .task(id: m.signedIn ? m.dayCheck : nil) {
                            if m.signedIn, let key = m.dayCheck { await m.checkSavedDay(key) }
                        }
                        .task(id: m.busy ? "" : m.focusRequest) {
                            let request = m.focusRequest
                            guard !m.busy, !request.isEmpty else { return }
                            await Task.yield()
                            guard !Task.isCancelled, m.focusRequest == request else { return }
                            if request.hasPrefix("section-") {
                                focus = nil
                                m.focusRequest = ""
                                proxy.scrollTo(request, anchor: .top)
                                return
                            }
                            let group =
                                ["result", "parts", "gas"].contains(request)
                                || (request == "after" && m.evidence == nil)
                            focus = group ? nil : request
                            m.focusRequest = ""
                            proxy.scrollTo(request, anchor: .center)
                        }
                        .task(id: focusTarget) {
                            guard let value = focus else { return }
                            try? await Task.sleep(for: .milliseconds(280))
                            guard !Task.isCancelled, focus == value else { return }
                            // Center the group including its correction. The system's
                            // minimum scroll only guarantees visibility of the caret.
                            proxy.scrollTo(value, anchor: .center)
                            guard isReport else { return }
                            // UIKit can finish its caret scroll after the requested scroll.
                            // Recheck the measured group once, only during this focus change.
                            try? await Task.sleep(for: .milliseconds(280))
                            guard !Task.isCancelled, focus == value, coveredCorrection == value else { return }
                            proxy.scrollTo(value, anchor: .center)
                        }
                }
                if showsTabs && focus == nil && !inList { DayDock(model: m) }
                if m.signedIn && !workspace.updateRequired && !m.locked && route.page != .new
                    && route.canReviewFailedDraft && m.draftWriteFailed
                {
                    Divider()
                    HStack(spacing: 8) {
                        action("Retry saving draft") { m.flush() }
                        formKeyboardButton
                    }.padding(.horizontal, 12).padding(.vertical, 6)
                } else if m.signedIn && !workspace.updateRequired && !m.locked
                    && (route.page == .repair || route.page == .edit)
                {
                    reportFooter(
                        brief: compactReport(
                            focus != nil, geometry.size.width - 104, geometry.size.height, fieldSize))
                } else if m.signedIn && !workspace.updateRequired && !m.locked && route.page == .new {
                    newJobFooter
                } else if m.signedIn && !workspace.updateRequired && !m.locked && route.page == .start
                    && diagnosisAction != .hidden
                {
                    startFooter
                } else if focus != nil {
                    HStack {
                        Spacer()
                        Button {
                            focus = nil
                        } label: {
                            Text("Done").frame(minWidth: 70, minHeight: 48).contentShape(Rectangle())
                        }.accessibilityIdentifier("dismiss-keyboard")
                    }.background(Color.mist)
                } else if m.signedIn && !nested && !workspace.updateRequired {
                    tabBar
                }
            }.background(Color.white).disabled(m.busy)
        }.overlay {
            if !m.transferProgress.isEmpty && !m.photo.hasPreview {
                ZStack {
                    Color.navy.opacity(0.36).ignoresSafeArea()
                    panel(.mist) {
                        ProgressView(m.transferProgress)
                        action(route.page == .identify ? "Cancel scan" : "Stop sending", primary: false) {
                            m.stopTransfer()
                        }
                    }.padding(25)
                }.accessibilityAddTraits(.isModal)
            }
        }.alert(
            "Leave this issue?", isPresented: Binding(get: { m.showLeaveIssue }, set: { m.showLeaveIssue = $0 })
        ) {
            Button("Save for later") { m.leaveIssue(discard: false) }
            Button("Discard changes", role: .destructive) { m.leaveIssue(discard: true) }
            Button("Keep editing", role: .cancel) {}
        } message: {
            Text("Save the issue and attachments on this phone or discard your changes.")
        }
        .overlay { if phase != .active { Color.white.ignoresSafeArea() } }
        .alert(
            "Draft not saved",
            isPresented: Binding(
                get: {
                    m.draftExit != nil && m.signedIn && workspace.signedIn && !workspace.updateRequired && !m.locked
                }, set: { if !$0 { m.draftExit = nil } }), presenting: m.draftExit
        ) { review in
            Button("Keep editing", role: .cancel) {}
            Button("Leave without saving", role: .destructive) { m.leaveFailedDraft(review) }
        } message: { _ in
            Text("Leaving loses your latest edits. Any earlier draft stays on this phone.")
        }
        .alert("Discard report edits?", isPresented: Binding(get: { m.showDiscard }, set: { m.showDiscard = $0 })) {
            Button("Keep editing", role: .cancel) {}
            Button("Discard edits", role: .destructive) { m.leaveEditor() }
        } message: {
            Text("Your changes have not been sent.")
        }
        .fullScreenCover(item: $gallery) { selection in
            EvidenceViewer(workspace: workspace, source: selection) { gallery = nil }
        }
        .onChange(of: workspace.epoch) { _, _ in gallery = nil }
        .onChange(of: m.record.id) { _, id in
            if id.isEmpty || id != route.id { gallery = nil }
        }
        .modifier(Connectivity(model: m))
        .modifier(PhotoPresentation(m: m))
        .onChange(of: workspace.signedIn) { _, active in
            if m.signedIn && !active { m.streamFailed(ServiceError(refusal(401, [:]), status: 401)) }
        }
        .onChange(of: phase) { _, phase in
            if phase == .active { m.resume() } else { m.pause() }
        }
        .task { m.start() }
        // Keep a single observer as the shortcut moves during resizing and typing.
        .task(id: dayWatch) {
            guard dayWatch != nil else { return }
            do { try await m.watchDay() } catch { if !Task.isCancelled { m.streamFailed(error) } }
        }
        // A cold launch can create this view while the scene is inactive.
        // Bind the clock to the scene, and restore the account only once.
        .task(id: phase) {
            guard phase == .active else { return }
            var seconds = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled else { return }
                seconds += 1
                m.tick(seconds)
            }
        }
    }

    @ViewBuilder var formKeyboardButton: some View {
        if focus != nil {
            Button {
                focus = nil
            } label: {
                Image(systemName: "keyboard.chevron.compact.down").frame(width: 48, height: 48)
            }.accessibilityLabel("Hide keyboard").accessibilityIdentifier("dismiss-keyboard")
        }
    }

    var logo: some View {
        HStack(spacing: 8) {
            Image("LaunchMark").renderingMode(.original).resizable().frame(width: 34, height: 34)
                .clipShape(RoundedRectangle(cornerRadius: 9)).accessibilityHidden(true)
            Text("DuctDelta").font(.custom("Geist-SemiBold", size: 23)).tracking(-1).foregroundStyle(Color.ink)
        }
    }

    @ViewBuilder var topBar: some View {
        HStack(spacing: 5) {
            if nested {
                Button {
                    m.back()
                } label: {
                    Image(systemName: "chevron.left").frame(width: 48, height: 48)
                }.accessibilityLabel("Back")
                if route.page == .find {
                    input("q", "Find a job", "Find a job", done: m.retryLookup).padding(.vertical, 4)
                } else if m.visitTarget != nil {
                    ViewThatFits(in: .horizontal) {
                        copy("Diagnosis", .ink, 18, true).fixedSize(horizontal: true, vertical: true)
                        copy("Visit", .ink, 18, true)
                    }.frame(maxWidth: .infinity, alignment: .leading).accessibilityLabel("Diagnosis")
                } else {
                    copy(route.page.rawValue, .ink, 18, true)
                }
                if route.page == .job && !data.id.isEmpty && data.id == route.id { JobMenu(m: m) }
            } else {
                logo.padding(.leading, 10)
                Spacer()
            }
            if !nested || route.page == .history {
                Button {
                    m.go(.find, "", field("assigned"))
                } label: {
                    Image(systemName: "magnifyingglass").frame(width: 48, height: 48)
                }.accessibilityLabel("Find a job")
            }
            if let target = m.visitTarget {
                VisitMenu(m: m, target: target)
            } else if route.page != .reading && route.page != .find {
                Button {
                    m.perform { try await m.refresh() }
                } label: {
                    Image(systemName: "arrow.clockwise").frame(width: 48, height: 48)
                }.accessibilityLabel("Refresh")
            }
        }.padding(.horizontal, 8).frame(minHeight: 54)
        let saved = workspace.savedDetail(route, data)
        if route.page != .sync && (workspace.offline || !workspace.queue.isEmpty) {
            let status =
                workspace.queue.isEmpty && !saved.isEmpty ? "Offline" : workspace.counts.status(workspace.offline)
            Button {
                m.go(.sync)
            } label: {
                VStack(spacing: 1) {
                    Text(status).font(.custom("Geist-SemiBold", size: 15))
                    if !saved.isEmpty { Text(saved).font(.custom("Geist-Medium", size: 14)) }
                }
                .padding(.horizontal, 8).padding(.vertical, 3)
                .foregroundStyle(.white).frame(maxWidth: .infinity, minHeight: 48).background(Color.navy)
                // The middle of the two-line banner can land between the text runs.
                .contentShape(Rectangle())
            }.buttonStyle(.plain)
                .accessibilityLabel(status).accessibilityValue(saved)
                .accessibilityHint("Opens Sync to review changes")
                .id(route)
        } else if !saved.isEmpty {
            Text(saved).font(.custom("Geist-Medium", size: 15))
                .padding(.horizontal, 8).padding(.vertical, 7).frame(maxWidth: .infinity)
                .foregroundStyle(Color.onSecondary).background(Color.sky)
        }
    }

    var tabBar: some View {
        HStack(spacing: 5) {
            ForEach(tabs.indices, id: \.self) { index in
                let item = tabs[index]
                let selected = item.0 == route.page
                Button {
                    m.go(item.0)
                } label: {
                    VStack(spacing: 4) {
                        Image(systemName: item.1).font(.system(size: 21)).accessibilityHidden(true)
                        Text(item.0.rawValue).font(.custom("Geist-SemiBold", size: 13))
                            .lineLimit(1).minimumScaleFactor(0.8).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    }.padding(.vertical, 9).frame(maxWidth: .infinity, minHeight: 60)
                        .foregroundStyle(item.0 == .new ? Color.white : selected ? .onSecondary : .muted)
                        .background(
                            item.0 == .new ? Color.cobalt : selected ? .sky : .white,
                            in: RoundedRectangle(cornerRadius: 16))
                }.accessibilityLabel(item.0.rawValue).accessibilityAddTraits(selected ? .isSelected : [])
            }
        }.padding(7).overlay(alignment: .top) { Divider() }
    }

    func input(
        _ name: String, _ label: String, _ hint: String = "", lines: Int = 1,
        next: String? = nil, inlineWarning: String? = nil, initialValue: String = "", done: (() -> Void)? = nil
    ) -> some View {
        let value = Binding(
            get: { m.fields[name] ?? initialValue },
            set: { text in
                if name == "code" { m.enterCode(text) } else { set(name, text) }
            })
        let problem = inlineWarning ?? m.reportWarnings.first(where: { $0.field == name })?.message
        let viewport = isReport && focus == name ? reportHeight : 0
        let correction = problem == nil ? 0 : warningHeights[name, default: 0]
        let rows = repairLines(lines, viewport, fieldSize * 1.3, correction)
        return VStack(alignment: .leading, spacing: 6) {
            if route.page != .find { copy(label, .ink, 15, true) }
            HStack(spacing: 0) {
                TextField(
                    label, text: value, prompt: Text(hint).foregroundColor(.muted),
                    axis: lines > 1 ? .vertical : .horizontal
                )
                .lineLimit(min(lines, rows)...rows)
                .keyboardType(
                    name == "email"
                        ? .emailAddress
                        : name == "code"
                            ? .numberPad
                            : name.hasPrefix("qty") || name.hasPrefix("charged") || name.hasPrefix("recovered")
                                ? .decimalPad : .default
                )
                .textContentType(name == "email" ? .emailAddress : name == "code" ? .oneTimeCode : nil)
                .textInputAutocapitalization(lines > 1 ? .sentences : .never)
                .autocorrectionDisabled(lines == 1).focused($focus, equals: name)
                .submitLabel(route.searchInput(name) ? .search : next == nil ? .done : .next)
                .onSubmit {
                    if name != "pendingCode" || value.wrappedValue.isEmpty { focus = next }
                    done?()
                }
                .font(.custom("Geist-Regular", size: 17)).foregroundStyle(Color.ink)
                .padding(14)
                .accessibilityLabel(label).accessibilityIdentifier(name)
                .accessibilityHint(problem ?? hint)
                if route.searchInput(name) && !value.wrappedValue.isEmpty {
                    Button {
                        set(name, "")
                        focus = name
                    } label: {
                        Image(systemName: "xmark.circle.fill").frame(width: 48, height: 48).contentShape(
                            Rectangle())
                    }.accessibilityLabel("Clear search").accessibilityIdentifier("clear-" + name)
                }
            }
            .frame(minHeight: 55).background(Color.white, in: RoundedRectangle(cornerRadius: 14))
            .overlay(
                RoundedRectangle(cornerRadius: 14).stroke(
                    problem != nil ? Color.red : focus == name ? Color.cobalt : .strongBorder,
                    lineWidth: focus == name ? 2 : 1))
            if let problem {
                copy(problem, .danger, 15, true)
                    .onGeometryChange(for: CGFloat.self) {
                        $0.size.height
                    } action: { height in
                        warningHeights[name] = height
                    }
                    .onDisappear { warningHeights[name] = nil }
            }
        }
        .onGeometryChange(for: Bool.self) { geometry in
            guard viewport > 0, problem != nil else { return false }
            let frame = geometry.frame(in: .scrollView)
            return clippedCorrection(top: frame.minY, height: frame.height, viewport: viewport)
        } action: { covered in
            if covered {
                coveredCorrection = name
            } else if coveredCorrection == name {
                coveredCorrection = nil
            }
        }
        .id(name)
    }

    @ViewBuilder func login(_ height: CGFloat) -> some View {
        let typing = focus != nil
        let narrow = height < 470 || textSize >= .xxLarge
        let layout = CodeLayout(typing: typing, compact: narrow, digits: field("code").count, wait: m.verifySeconds)
        if !typing || (!m.codeSent && layout.showWelcome) {
            logo
            if !typing && !m.codeSent && !workspace.serverChanged && height > 560 && !narrow && m.error.isEmpty {
                StudioPhoto(height: min(290, max(120, height - 480)))
            }
        }
        if m.codeSent {
            if !typing { heading("Check your email", 32) }
            HStack(spacing: 8) {
                if typing {
                    Button {
                        focus = nil
                        m.back()
                    } label: {
                        Image(systemName: "chevron.left").frame(width: 48, height: 48).background(
                            Color.sky, in: Circle())
                    }.accessibilityLabel("Change email")
                }
                copy(field("email"), .ink, 17, true)
            }
            input("code", "Email code", "6 digits", done: { m.login() })
            if !m.error.isEmpty {
                warning(layout.feedback(m.error), danger: true)
            } else {
                copy(layout.expiry, .muted, 15)
            }
            if layout.showVerify {
                action(
                    m.verifySeconds > 0 ? "Retry in \(m.verifySeconds) s" : "Verify & sign in",
                    enabled: field("code").count == 6 && m.verifySeconds == 0
                ) { m.login() }
            }
            if m.resendSeconds > 0 {
                copy("Resend in \(m.resendSeconds) s", .muted, 15, true)
            } else {
                link("Send a new code", "envelope") { m.login(resend: true) }
            }
            if !typing { link("Change email", "pencil") { m.back() } }
        } else {
            if workspace.serverChanged {
                if layout.showWelcome {
                    heading("Server changed", 30)
                    copy(
                        "Keep this app installed. Ask your lead to restore the original server connection to finish earlier work.",
                        .ink, 17)
                } else {
                    warning("Server changed. Earlier work needs the original server.")
                }
            } else if layout.showWelcome {
                heading("Welcome back", 34)
                copy("Enter your work email to receive a sign-in code.", .muted, 17)
            }
            input("email", "Work email", narrow ? "me@work.test" : "you@company.com", done: { m.login() })
            if !m.error.isEmpty { warning(layout.feedback(m.error), danger: true) }
            action(
                m.resendSeconds > 0 ? "Retry in \(m.resendSeconds) s" : "Send code",
                enabled: m.resendSeconds == 0 && !field("email").isEmpty
            ) { m.login() }
        }
        if focus == nil {
            link("No invite or code?", "questionmark.circle") { signInHelp.toggle() }
            if signInHelp {
                copy(
                    "Check your work email and spam folder. Ask your company administrator to check your invitation."
                )
                action("Email your administrator", primary: false) {
                    if let url = URL(string: "mailto:?subject=DuctDelta%20invitation") {
                        openURL(url) { accepted in
                            if !accepted {
                                m.error = "Couldn’t open email. Contact your company administrator directly."
                            }
                        }
                    }
                }
            }
            DataUse()
        }
    }

    @ViewBuilder var content: some View {
        if !route.path.isEmpty && data.isEmpty {
            if m.busy && [.job, .report, .visit, .log].contains(route.page) {
                LoadingDetail(workspace: workspace, route: route)
            }
            if route.page == .day && !m.busy {
                link("History", "clock.arrow.circlepath") { m.go(.history, "", field("assigned")) }
            }
            if !m.busy { action("Try again") { m.perform { try await m.load() } } }
        } else {
            switch route.page {
            case .day: jobs
            case .find, .history: jobMatches
            case .new, .job, .start, .unit, .identify: workOrder
            case .profile, .sync, .correct, .account, .drafts, .devices, .signOut: profile
            case .library, .document: library
            case .help, .inbox, .reply, .plan: handoff
            case .visit, .reading, .evidence, .log: visit
            case .repair, .report, .edit: repair
            }
        }
    }
}

private struct LoadingDetail: View {
    let workspace: Workspace
    let route: Route
    @State private var preview: DetailPreview?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            copy("Checking for updates…", .muted, 15)
            if let preview {
                kicker(preview.stamp)
                heading(preview.title, 27)
                if !preview.subtitle.isEmpty { copy(preview.subtitle, .muted, 16, true) }
                if !preview.text.isEmpty { panel { copy(preview.text, .ink, 18) } }
            }
        }
        .task(id: route) {
            // Skip the saved copy on a quick response. Leaving this screen cancels the read.
            do {
                try await Task.sleep(for: .milliseconds(250))
                preview = try await workspace.detailPreview(route)
            } catch { return }
        }
    }
}
