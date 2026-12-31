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

// The count and saved time form one button even as the user opens a different
// record. One Text keeps the line break inside the same accessibility target.
private struct SyncStrip: View {
    let status: String
    let saved: String
    let open: () -> Void

    private var label: Text {
        let count = Text(verbatim: status).font(.custom("Geist-SemiBold", size: 15))
        guard !saved.isEmpty else { return count }
        let stamp = Text(verbatim: saved).font(.custom("Geist-Medium", size: 14))
        return Text("\(count)\n\(stamp)")
    }

    var body: some View {
        Button(action: open) {
            label.multilineTextAlignment(.center).lineSpacing(1)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .frame(maxWidth: .infinity, minHeight: 48)
                .foregroundStyle(.white).background(Color.navy)
                .contentShape(Rectangle())
        }.buttonStyle(.plain)
            .accessibilityLabel(status)
            .accessibilityValue(saved)
            .accessibilityHint(CommonStrings.openSync)
    }
}

// Stop automatic positioning only when the technician takes over.
// Scrolling to a field or a saved manual row is not a drag.
private struct UserScrollObserver: ViewModifier {
    let enabled: Bool
    let moved: () -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.onScrollPhaseChange { _, phase in
                if enabled && phase == .interacting { moved() }
            }
        } else if enabled {
            content.simultaneousGesture(DragGesture(minimumDistance: 12).onChanged { _ in moved() })
        } else {
            content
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
    @State private var formHeight: CGFloat = 0
    @State private var editorScroll = EditorScroll()
    @State private var labelHeights = [String: CGFloat]()
    @State private var warningHeights = [String: CGFloat]()
    private var tracksEditor: Bool {
        route.page == .repair || route.page == .edit || route.page == .visit
    }
    private var focusTarget: String {
        guard let focus else { return "" }
        guard tracksEditor else { return focus }
        return [route.draft, focus, String(Int(formHeight)), String(Int(warningHeights[focus] ?? 0))].joined(
            separator: "|")
    }
    @State private var signInHelp = false
    @State var stepAction: StepAction?
    @State var showProposalFeedback = false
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
    private var showsSync: Bool {
        route.page != .sync && (workspace.offline || !workspace.queue.isEmpty)
    }
    var field: (String) -> String { m.field }
    var set: (String, String) -> Void { m.set }
    var nested: Bool { m.canBack || ![Page.day, .library, .profile].contains(route.page) }
    private var showsTabs: Bool { m.signedIn && !nested && !workspace.updateRequired }
    private var dayWatch: Int? { showsTabs && phase == .active ? m.dayGeneration : nil }
    private var tabs: [(Page, String)] {
        [(.day, "calendar"), (.library, "book"), (.profile, "person"), (.new, "plus")]
    }

    private func fieldPage(_ size: CGSize, inList: Bool) -> some View {
        let compact = size.width < 360
        let meterSpacing: CGFloat = size.height < 700 ? 5 : 7
        let spacing: CGFloat =
            !m.signedIn && focus != nil ? 8 : route.page == .reading ? meterSpacing : compact ? 12 : 16
        let inset: CGFloat = !m.signedIn && (textSize >= .xxLarge || compact) ? 10 : compact ? 14 : 20
        return VStack(alignment: .leading, spacing: spacing) {
            Color.clear.frame(height: 0).id("start")
            if !m.error.isEmpty && !(workspace.updateRequired && m.error == refusal(426, [:]))
                && (m.signedIn || m.locked || workspace.updateRequired || workspace.origin.isEmpty)
            {
                warning(m.error, danger: true)
            }
            if !workspace.updateRequired && !m.notice.isEmpty
                && !(route.page == .visit && m.notice == CommonStrings.saved)
            {
                panel(.sky) { copy(m.notice, .onSecondary, 15, true) }
            }
            if workspace.origin.isEmpty {
                heading(AccountStrings.setupIncomplete)
                copy(
                    AccountStrings.missingServer
                )
            } else if workspace.updateRequired {
                updateGate()
            } else if m.opening {
                VStack(spacing: 18) {
                    logo
                    ProgressView().accessibilityHidden(true)
                    Text(AccountStrings.checking)
                        .font(.custom("Geist-Regular", size: 16, relativeTo: .body))
                        .foregroundStyle(Color.muted).multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, minHeight: size.height * 0.72)
            } else if m.locked {
                action(CommonStrings.retry) { m.start() }
            } else if !m.signedIn {
                login(size.height)
            } else {
                if inList { DayDock(model: m, inList: true) }
                content(compactDay: compactDay(size)).id(route)
            }
        }
        .padding(.horizontal, inset)
        .padding(.bottom, 24).frame(maxWidth: 680)
    }

    private func formScroll(_ size: CGSize, inList: Bool, proxy: ScrollViewProxy) -> some View {
        ScrollView {
            fieldPage(size, inList: inList)
        }
        .coordinateSpace(.named("field-form"))
        .scrollDismissesKeyboard(.interactively)
        .modifier(
            UserScrollObserver(enabled: tracksEditor || route.page == .library) {
                if tracksEditor { editorScroll.movedByHand = true } else { m.stopManualReturn() }
            }
        )
        .onChange(of: focus) { _, _ in editorScroll.movedByHand = false }
        .onGeometryChange(for: CGFloat.self) {
            $0.size.height
        } action: { height in
            formHeight = height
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
    }

    private func feedbackScroll(_ size: CGSize, inList: Bool, proxy: ScrollViewProxy) -> some View {
        formScroll(size, inList: inList, proxy: proxy)
            .onPreferenceChange(VoiceReveal.self) { (target: VoiceReveal?) in
                guard let target else { return }
                Task { @MainActor in
                    focus = nil
                    proxy.scrollTo(target.control)
                }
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
    }

    private func fieldScroll(_ size: CGSize, inList: Bool, proxy: ScrollViewProxy) -> some View {
        feedbackScroll(size, inList: inList, proxy: proxy)
            .onChange(of: visibleCheck) { _, check in
                guard check > 0 else { return }
                focus = nil
                stepAction = nil
                showProposalFeedback = false
                showCauses = false
                proxy.scrollTo("start", anchor: .top)
            }
            .onChange(of: route) { _, _ in
                focus = nil
                stepAction = nil
                showProposalFeedback = false
                showCauses = false
                gallery = nil
                issueImage = 0
                proxy.scrollTo("start", anchor: .top)
            }
            .onChange(of: m.signedIn) { _, _ in proxy.scrollTo("start", anchor: .top) }
            .onPreferenceChange(ManualRowTarget.self) { (target: ManualRowTarget?) in
                guard let target else { return }
                // Defer until the route's initial scroll has completed.
                Task { @MainActor in restoreManualRow(target, proxy: proxy) }
            }
    }

    private func restoreManualRow(_ target: ManualRowTarget, proxy: ScrollViewProxy) {
        guard target.awaitingVisit == m.awaitingDayVisit else { return }
        m.revealManualResult(target.key) {
            proxy.scrollTo(target.index, anchor: .center)
        }
    }

    private func focusedForm(_ size: CGSize, inList: Bool, proxy: ScrollViewProxy) -> some View {
        let adjustment = tracksEditor ? editorScroll.adjustment(for: focus) : nil
        return fieldScroll(size, inList: inList, proxy: proxy)
            .task(id: focusTarget) {
                guard let value = focus else { return }
                try? await Task.sleep(for: .milliseconds(280))
                guard !Task.isCancelled, focus == value, !tracksEditor || !editorScroll.movedByHand else { return }
                proxy.scrollTo(value, anchor: .center)
            }
            .task(id: adjustment) {
                guard let adjustment else { return }
                // A caret reveal can consume a scroll request without changing
                // the measured offset. In that case SwiftUI won't restart this
                // task. Retry only while the same group is still clipped.
                for delay in EditorScroll.settleDelays {
                    try? await Task.sleep(for: delay)
                    guard !Task.isCancelled, editorScroll.adjustment(for: focus) == adjustment else { return }
                    proxy.scrollTo(adjustment.field, anchor: .center)
                }
            }
    }

    private func scrollingContent(_ size: CGSize, inList: Bool) -> some View {
        ScrollViewReader { proxy in
            focusedForm(size, inList: inList, proxy: proxy)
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
                    if tracksEditor { editorScroll.movedByHand = false }
                    focus = group ? nil : request
                    m.focusRequest = ""
                    proxy.scrollTo(request, anchor: .center)
                }
        }
    }

    @ViewBuilder private func fieldFooter(_ size: CGSize) -> some View {
        if m.signedIn && !workspace.updateRequired && !m.locked && route.page != .new
            && route.canReviewFailedDraft && m.draftWriteFailed
        {
            Divider()
            HStack(spacing: 8) {
                action(CommonStrings.retryDraft) { m.flush() }
                formKeyboardButton
            }.padding(.horizontal, 12).padding(.vertical, 6)
        } else if m.signedIn && !workspace.updateRequired && !m.locked
            && (route.page == .repair || route.page == .edit)
        {
            reportFooter(
                brief: compactReport(
                    focus != nil, size.width - 104, size.height, fieldSize))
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
                    Text(CommonStrings.done)
                        .frame(minWidth: 70, minHeight: 48, alignment: .trailing)
                        .padding(.trailing, 18)
                        .contentShape(Rectangle())
                }.accessibilityIdentifier("dismiss-keyboard")
            }.background(Color.mist)
        } else if m.signedIn && !nested && !workspace.updateRequired {
            tabBar
        }
    }

    var body: some View {
        let _ = m.revision
        GeometryReader { geometry in
            let inList = showsTabs && focus == nil && scrollDayShortcut(route.page, geometry.size.height, fieldSize)
            VStack(spacing: 0) {
                if m.signedIn && !workspace.updateRequired { topBar(compactDay: compactDay(geometry.size)) }
                if m.checkingPlan { copy(CommonStrings.checkingPlan, .muted, 15) }
                if m.busy && (!m.opening || workspace.updateRequired) {
                    ProgressView().controlSize(.small).accessibilityLabel(CommonStrings.loading)
                }
                scrollingContent(geometry.size, inList: inList)
                if showsTabs && focus == nil && !inList { DayDock(model: m) }
                fieldFooter(geometry.size)
            }.background(Color.white).disabled(m.busy)
        }.overlay {
            if !m.transferProgress.isEmpty && !m.photo.hasPreview {
                ZStack {
                    Color.navy.opacity(0.36).ignoresSafeArea()
                    panel(.mist) {
                        ProgressView(m.transferProgress)
                        action(
                            route.page == .identify ? CommonStrings.cancelScan : CommonStrings.stopSending,
                            primary: false
                        ) {
                            m.stopTransfer()
                        }
                    }.padding(25)
                }.accessibilityAddTraits(.isModal)
            }
        }.alert(
            DraftStrings.leaveIssue, isPresented: Binding(get: { m.showLeaveIssue }, set: { m.showLeaveIssue = $0 })
        ) {
            Button(DraftStrings.saveLater) { m.leaveIssue(discard: false) }
            Button(DraftStrings.discardChanges, role: .destructive) { m.leaveIssue(discard: true) }
            Button(DraftStrings.keepEditing, role: .cancel) {}
        } message: {
            Text(DraftStrings.leaveInfo)
        }
        .overlay { if phase != .active { Color.white.ignoresSafeArea() } }
        .alert(
            DraftStrings.notSaved,
            isPresented: Binding(
                get: {
                    m.draftExit != nil && m.signedIn && workspace.signedIn && !workspace.updateRequired && !m.locked
                }, set: { if !$0 { m.draftExit = nil } }), presenting: m.draftExit
        ) { review in
            Button(DraftStrings.keepEditing, role: .cancel) {}
            Button(DraftStrings.leaveWithoutSaving, role: .destructive) { m.leaveFailedDraft(review) }
        } message: { _ in
            Text(DraftStrings.loseEdits)
        }
        .alert(
            DraftStrings.discardEditsQuestion,
            isPresented: Binding(get: { m.showDiscard }, set: { m.showDiscard = $0 })
        ) {
            Button(DraftStrings.keepEditing, role: .cancel) {}
            Button(DraftStrings.discardEdits, role: .destructive) { m.leaveEditor() }
        } message: {
            Text(DraftStrings.unsent)
        }
        .fullScreenCover(item: $gallery) { selection in
            EvidenceViewer(workspace: workspace, source: selection) { gallery = nil }
        }
        .sensoryFeedback(.success, trigger: m.reportDelivered) { _, delivered in delivered }
        .onChange(of: m.copyResult?.announcement) { _, message in
            if let message { UIAccessibility.post(notification: .announcement, argument: message) }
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

    private func pageTitle(short: String) -> some View {
        ViewThatFits(in: .horizontal) {
            copy(route.page.title, .ink, 18, true).fixedSize(horizontal: true, vertical: true)
            copy(short, .ink, 18, true)
        }.frame(maxWidth: .infinity, alignment: .leading).accessibilityLabel(route.page.title)
    }

    @ViewBuilder var formKeyboardButton: some View {
        if focus != nil {
            Button {
                focus = nil
            } label: {
                toolbarIcon("keyboard.chevron.compact.down")
            }.accessibilityLabel(CommonStrings.hideKeyboard).accessibilityIdentifier("dismiss-keyboard")
        }
    }

    var brandMark: some View {
        Image("LaunchMark").renderingMode(.original).resizable().frame(width: 34, height: 34)
            .clipShape(RoundedRectangle(cornerRadius: 9)).accessibilityHidden(true)
    }

    var logo: some View {
        HStack(spacing: 8) {
            brandMark
            Text(AccountStrings.appName).font(.custom("Geist-SemiBold", size: 23)).tracking(-1).foregroundStyle(
                Color.ink)
        }
    }

    // Both the toolbar and the scrollable list use the same safe-area measurement.
    private func compactDay(_ size: CGSize) -> Bool {
        route.page == .day && !nested && !data.isEmpty
            && (textSize.isAccessibilitySize || (size.width < size.height && size.height < 700))
    }

    @ViewBuilder func topBar(compactDay: Bool) -> some View {
        HStack(spacing: 5) {
            if nested {
                Button {
                    m.back()
                } label: {
                    toolbarIcon("chevron.left")
                }.accessibilityLabel(CommonStrings.back)
                if route.page == .find {
                    input("q", Page.find.title, Page.find.title, done: m.retryLookup).padding(.vertical, 4)
                } else if route.page == .reading && showsSync {
                    // The card names the measurement. Use the title slot for Sync so a
                    // dropped connection cannot move a different key under a finger.
                    SyncStrip(status: workspace.counts.status(workspace.offline), saved: "") { m.go(.sync) }
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                } else if m.visitTarget != nil {
                    pageTitle(short: CommonStrings.visit)
                } else if route.page == .repair || route.page == .edit {
                    pageTitle(short: ReportStrings.shortTitle)
                } else {
                    copy(route.page.title, .ink, 18, true)
                }
                if route.page == .job && !data.id.isEmpty && data.id == route.id { JobMenu(m: m) }
            } else if compactDay {
                if !textSize.isAccessibilitySize || m.dayCheck == nil {
                    brandMark.padding(.leading, 10)
                }
                dayTools(inToolbar: true)
            } else {
                logo.padding(.leading, 10)
                Spacer()
            }
            if !nested || route.page == .history {
                Button {
                    m.go(.find, "", field("assigned"))
                } label: {
                    toolbarIcon("magnifyingglass")
                }.accessibilityLabel(Page.find.title)
            }
            if let target = m.visitTarget {
                VisitMenu(m: m, target: target)
            } else if route.page != .reading && route.page != .find {
                Button {
                    m.perform { try await m.refresh() }
                } label: {
                    toolbarIcon("arrow.clockwise")
                }.accessibilityLabel(CommonStrings.refresh)
            }
        }.padding(.horizontal, 8).frame(minHeight: 54)
        let saved = workspace.savedDetail(route, data)
        if route.page != .reading && showsSync {
            let status =
                workspace.queue.isEmpty && !saved.isEmpty
                ? CommonStrings.offline : workspace.counts.status(workspace.offline)
            SyncStrip(status: status, saved: saved) { m.go(.sync) }
                .zIndex(1)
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
                let shape = RoundedRectangle(cornerRadius: 16)
                Button {
                    m.go(item.0)
                } label: {
                    VStack(spacing: 4) {
                        Image(systemName: item.1).font(.system(size: 21)).accessibilityHidden(true)
                        Text(item.0.title).font(.custom("Geist-SemiBold", size: 13))
                            .lineLimit(1).minimumScaleFactor(0.8).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    }.padding(.vertical, 9).frame(maxWidth: .infinity, minHeight: 60)
                        .foregroundStyle(item.0 == .new ? Color.cobalt : selected ? .onSecondary : .muted)
                        .background(selected ? Color.sky : .white, in: shape)
                        .overlay {
                            if item.0 == .new { shape.strokeBorder(Color.cobalt, lineWidth: 1.5) }
                        }
                }.accessibilityLabel(item.0.title).accessibilityAddTraits(selected ? .isSelected : [])
            }
        }.padding(7).overlay(alignment: .top) { Divider() }
    }

    @ViewBuilder private func inputLabel(_ label: String, short: String?) -> some View {
        if let short {
            ViewThatFits(in: .horizontal) {
                copy(label, .ink, 15, true).fixedSize(horizontal: true, vertical: false)
                copy(short, .ink, 15, true)
            }
        } else {
            copy(label, .ink, 15, true)
        }
    }

    func input(
        _ name: String, _ label: String, _ hint: String = "", lines: Int = 1,
        next: String? = nil, inlineWarning: String? = nil, initialValue: String = "",
        shortLabel: String? = nil, done: (() -> Void)? = nil
    ) -> some View {
        let value = Binding(get: { m.fields[name] ?? initialValue }, set: m.inputChange(name))
        let problem = inlineWarning ?? m.reportWarnings.first(where: { $0.field == name })?.message
        let viewport = tracksEditor && focus == name ? formHeight : 0
        let correction = problem == nil ? 0 : warningHeights[name, default: 0]
        // Showing the caret can leave the field outline behind the controls
        // above the keyboard, even before there is a validation error.
        let checkPosition = viewport > 0 && !editorScroll.movedByHand
        let rows = editorLines(lines, viewport, fieldSize * 1.3, correction, labelHeight: labelHeights[name] ?? 0)
        return VStack(alignment: .leading, spacing: 6) {
            if route.page != .find {
                inputLabel(label, short: shortLabel)
                    .onGeometryChange(for: CGFloat.self) {
                        $0.size.height
                    } action: { height in
                        if tracksEditor && lines > 1 { labelHeights[name] = height }
                    }
            }
            HStack(spacing: 0) {
                FormTextField(
                    name: name, label: label, hint: hint, value: value, problem: problem,
                    lines: lines, rows: rows, focus: $focus,
                    returnKey: route.searchInput(name) ? .search : next == nil ? .done : .next
                ) {
                    if name != "pendingCode" || value.wrappedValue.isEmpty { focus = next }
                    done?()
                }
                if name == "update_by" {
                    PlanCalendarButton(value: value) {
                        PlanCalendar(value.wrappedValue, data.obj("pending"), m.companyDay())
                    }
                } else if route.searchInput(name) && !value.wrappedValue.isEmpty {
                    Button {
                        m.clearSearchInput(name)
                        focus = name
                    } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(Color.cobalt)
                            .frame(width: 48, height: 55).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                        .accessibilityLabel(CommonStrings.clearSearch).accessibilityIdentifier("clear-" + name)
                }
            }
            .frame(minHeight: 55).background(Color.white, in: RoundedRectangle(cornerRadius: 14))
            .overlay(
                RoundedRectangle(cornerRadius: 14).stroke(
                    problem != nil ? Color.danger : focus == name ? Color.cobalt : .strongBorder,
                    lineWidth: focus == name ? 2 : 1
                ).allowsHitTesting(false))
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
        .onGeometryChange(for: EditorScroll.Adjustment?.self) { geometry in
            guard checkPosition else { return nil }
            let frame = geometry.frame(in: .named("field-form"))
            return EditorScroll.Adjustment(name, top: frame.minY, height: frame.height, viewport: viewport)
        } action: { adjustment in
            editorScroll.measure(adjustment, for: name, focus: focus)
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
                StudioPhoto(height: min(290, max(120, height - 496)))
            }
        }
        if m.codeSent {
            if !typing { heading(SignInStrings.checkEmail, 32) }
            HStack(spacing: 8) {
                if typing {
                    Button {
                        focus = nil
                        m.back()
                    } label: {
                        Image(systemName: "chevron.left").frame(width: 48, height: 48).background(
                            Color.sky, in: Circle())
                    }.accessibilityLabel(SignInStrings.changeEmail)
                }
                copy(field("email"), .ink, 17, true)
            }
            input("code", SignInStrings.code, SignInStrings.length, done: m.loginSubmit())
            if !m.error.isEmpty {
                warning(layout.feedback(m.error), danger: true)
            } else {
                copy(layout.expiry, .muted, 15)
            }
            if layout.showVerify {
                action(
                    m.verifySeconds > 0 ? CommonStrings.retryIn(m.verifySeconds) : SignInStrings.verify,
                    enabled: field("code").count == 6 && m.verifySeconds == 0
                ) { m.login() }
            }
            if m.resendSeconds > 0 {
                copy(SignInStrings.resendIn(m.resendSeconds), .muted, 15, true)
            } else {
                link(SignInStrings.resend, "envelope") { m.login(resend: true) }
            }
            if !typing { link(SignInStrings.changeEmail, "pencil") { m.back() } }
        } else {
            if workspace.serverChanged {
                if layout.showWelcome {
                    heading(SignInStrings.serverChanged, 30)
                    copy(
                        SignInStrings.restoreEarlier,
                        .ink, 17)
                } else {
                    warning(SignInStrings.needsOriginal)
                }
            } else if layout.showWelcome {
                heading(SignInStrings.welcome, 34)
                copy(SignInStrings.instructions, .muted, 17)
            }
            input(
                "email", SignInStrings.email, narrow ? SignInStrings.compactExample : SignInStrings.example,
                done: m.loginSubmit())
            if !m.error.isEmpty { warning(layout.feedback(m.error), danger: true) }
            action(
                m.resendSeconds > 0 ? CommonStrings.retryIn(m.resendSeconds) : SignInStrings.send,
                enabled: m.resendSeconds == 0 && !field("email").isEmpty
            ) { m.login() }
        }
        if focus == nil {
            link(SignInStrings.missingCode, "questionmark.circle", expanded: signInHelp) { signInHelp.toggle() }
            if signInHelp {
                copy(
                    SignInStrings.checkInvite
                )
                action(SignInStrings.emailAdmin, primary: false) {
                    if let url = URL(string: "mailto:?subject=DuctDelta%20invitation") {
                        openURL(url) { accepted in
                            if !accepted {
                                m.error = SignInStrings.mailUnavailable
                            }
                        }
                    }
                }
            }
            DataUse()
        }
    }

    @ViewBuilder func content(compactDay: Bool) -> some View {
        if !route.path.isEmpty && data.isEmpty {
            if m.busy && [.job, .report, .visit, .log].contains(route.page) {
                LoadingDetail(workspace: workspace, route: route)
            }
            if route.page == .day && !m.busy {
                link(Page.history.title, "clock.arrow.circlepath") { m.go(.history, "", field("assigned")) }
            }
            if !m.busy { action(CommonStrings.tryAgain) { m.perform { try await m.load() } } }
        } else {
            switch route.page {
            case .day: jobs(compactDay: compactDay)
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

// Keep the editor's modifier chain behind a concrete view. Expanding it for
// every form in the page switch can exhaust the Swift release compiler.
private struct FormTextField: View {
    let name: String
    let label: String
    let hint: String
    let value: Binding<String>
    let problem: String?
    let lines: Int
    let rows: Int
    let focus: FocusState<String?>.Binding
    let returnKey: SubmitLabel
    let submit: () -> Void

    var body: some View {
        TextField(
            label, text: value, prompt: Text(hint).foregroundColor(.muted),
            axis: lines > 1 ? .vertical : .horizontal
        )
        .lineLimit(min(lines, rows)...rows)
        .keyboardType(
            name == "email"
                ? .emailAddress
                : name == "code" || name == "update_by"
                    ? .numberPad
                    : name.hasPrefix("qty") || name.hasPrefix("charged") || name.hasPrefix("recovered")
                        ? .decimalPad : .default
        )
        .textContentType(name == "email" ? .emailAddress : name == "code" ? .oneTimeCode : nil)
        .textInputAutocapitalization(lines > 1 ? .sentences : .never)
        .autocorrectionDisabled(lines == 1).focused(focus, equals: name)
        .submitLabel(returnKey)
        .onSubmit { submit() }
        .font(.custom("Geist-Regular", size: 17)).foregroundStyle(Color.ink)
        .padding(14)
        .accessibilityLabel(label).accessibilityIdentifier(name)
        .accessibilityHint(problem ?? hint)
    }
}

private struct LoadingDetail: View {
    let workspace: Workspace
    let route: Route
    @State private var preview: DetailPreview?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            copy(CommonStrings.checkingUpdates, .muted, 15)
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
