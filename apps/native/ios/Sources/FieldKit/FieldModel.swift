import Foundation

#if canImport(SwiftUI)
import Observation
#endif

// Raw values are persisted in existing draft keys. Use Page.title for display.
enum Page: String {
    case day = "Day"
    case library = "Library"
    case profile = "Profile"
    case new = "New job"
    case find = "Find a job"
    case history = "History"
    case job = "Work order"
    case unit = "Equipment"
    case identify = "Identify unit"
    case start = "Start diagnosis"
    case visit = "Diagnosis"
    case repair = "Repair report"
    case plan = "Follow-up"
    case report = "Service report"
    case document = "Manual page"
    case sync = "Sync"
    case devices = "Signed-in devices"
    case drafts = "Saved drafts"
    case help = "Ask a lead"
    case inbox = "Lead inbox"
    case reply = "Visit question"
    case evidence = "Visit evidence"
    case log = "Visit log"
    case correct = "Unsent report"
    case account = "App details"
    case signOut = "Sign out"
    case reading = "Meter reading"
    case edit = "Edit report"
}

struct Route: Hashable {
    let page: Page
    let id: String
    let context: String
    let version: Int

    init(_ page: Page, _ id: String = "", _ context: String = "", _ version: Int = 0) {
        self.page = page
        self.id = id
        self.context = context
        self.version = version
    }

    var path: String {
        switch page {
        case .day: return dayPath
        case .job, .start, .repair, .identify: return "/jobs/" + id
        case .unit: return "/assets/" + id
        case .visit, .reading, .evidence, .log: return "/sessions/" + id
        case .plan: return "/jobs/\(id)/follow-up"
        case .report, .edit: return "/fix-records/" + id
        case .document: return "/library/pages/" + id
        case .help: return "/sessions/\(id)/help"
        case .inbox: return "/help"
        case .reply: return "/help/" + id
        case .devices: return "/auth/sessions"
        default: return ""
        }
    }

    func searchInput(_ name: String) -> Bool {
        (page == .library && ["q", "modelQuery"].contains(name)) || (page == .find && name == "q")
            || (page == .identify && name == "unit") || (page == .new && name == "siteQuery")
    }

    func resetSearch(_ name: String) -> Bool {
        (searchInput(name) && name != "modelQuery")
            || (page == .identify && ["site", "manufacturer", "model", "mode"].contains(name))
            || (page == .library && ["filter", "kind", "document"].contains(name))
    }

    var draft: String {
        guard [.new, .start, .repair, .edit, .help, .reply, .plan, .identify, .reading, .visit].contains(page)
        else { return "" }
        return [page.rawValue, id, context, String(version)].joined(separator: "|")
    }

    init?(draft key: String) {
        let parts = key.components(separatedBy: "|")
        guard parts.count == 4, let page = Page(rawValue: parts[0]), let version = Int(parts[3]) else { return nil }
        self.init(page, parts[1], parts[2], version)
    }
}

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    var words: String { replacingOccurrences(of: "_", with: " ").capitalized }
    func fallback(_ other: String) -> String { isEmpty ? other : self }
}

#if canImport(SwiftUI)
@Observable
#endif
@MainActor
final class FieldModel {
    let workspace: Workspace
    let specs: [String: UnitSpec]
    private var stack = [Route(.day)]
    private(set) var route = Route(.day)
    var record: Record = [:]
    private(set) var currentWork: Record = [:]
    var results: Record = [:]
    var fields: [String: String] = [:]
    private var inputGeneration = 0
    private(set) var correction: CheckCorrection?
    private var correctionEpoch = 0
    var repairSections = RepairSections()
    var reportWarnings: [ReportWarning] = []
    var focusRequest = ""
    var transferProgress = ""
    private var operation: Task<Void, Never>?
    var devices = DevicePrompt()
    private var actionDelay: ActionDelay?
    private(set) var actionWait = 0
    var showLeaveIssue = false
    func stopTransfer() {
        if !transferProgress.isEmpty { operation?.cancel() }
    }
    var busy = false
    private(set) var reportDelivered = false
    var notice = ""
    var error = ""
    var signedIn = false
    var locked = false
    var codeSent = false
    private var loginLimits = LoginLimits()
    private var loginTime = Int(Date().timeIntervalSince1970)
    private(set) var retrySeconds = 0
    var resendSeconds: Int { loginLimits.remaining(field("email"), verifying: false, now: loginTime) }
    var verifySeconds: Int { loginLimits.remaining(field("email"), verifying: true, now: loginTime) }
    var photo = PhotoReview()
    var editingResult: VisitCorrection?
    var reportLinks: ReportOptions?
    var reportEquipment: Record = [:]
    var dayOrder: Record = [:]
    var dayReceipt: DayReport?
    var dayVisit: Record = [:]
    var preferredDayJob = ""
    var dayStage = ""
    var dayFailed = false
    var dayGeneration = 0
    private(set) var dayCheck: Int?
    var originalEdit: [String: String] = [:]
    var competingEdit: Record = [:]
    var editFailure = ""
    var editDeadline: Date?
    var reportDestination: Route {
        if let parent = stack.dropLast().last, parent.page == .report, parent.id == route.id { return parent }
        return Route(.report, route.id)
    }
    var showDiscard = false
    var reviewDraft = false
    var repairReady = false
    var editingPlan = false
    var checkingPlan = false
    var copyResult: CopyFeedback?
    private(set) var activity = 0
    private var resuming = false
    private var restored = false

    // A recovered session can wait on the profile check, replay and Day
    // before perform publishes signedIn. Never flash the login form then.
    var opening: Bool {
        if locked { return busy }
        return !restored || (!signedIn && workspace.signedIn)
    }

    private var pendingLink: (address: String, scheme: String, epoch: Int?)?

    func receiveLink(_ address: String, scheme: String) {
        guard address.utf8.count <= 100 else { return }
        pendingLink = (address, scheme, workspace.signedIn ? workspace.epoch : nil)
        followLink()
    }

    private func followLink() {
        guard let link = pendingLink, restored, foreground, !busy else { return }
        pendingLink = nil
        guard workspace.signedIn, !workspace.updateRequired else {
            if !workspace.signedIn { notice = AccountStrings.linkSignIn }
            return
        }
        guard link.epoch == nil || link.epoch == workspace.epoch else { return }
        guard !photo.pending, !editChanged, !showDiscard, !showLeaveIssue, draftExit == nil,
            route.page != .start || !issueChanged
        else {
            notice = AccountStrings.finishReview
            return
        }
        let epoch = workspace.epoch
        perform { [self] in
            guard epoch == workspace.epoch, flush() else { return }
            guard let next = try await workspace.resolveLink(link.address, scheme: link.scheme) else {
                notice = AccountStrings.linkUnavailable
                return
            }
            guard epoch == workspace.epoch else { return }
            try await openLink(next)
        }
    }
    var refreshNumber = 0
    var revision = 0
    private var searchPath = ""
    private var lookupAttempt = 0
    private(set) var checkingJobs = false
    private(set) var lookupFailure = ""
    var lookup: JobLookup {
        workspace.jobLookup(field("q"), field("assigned"), lookupAttempt, history: route.page == .history)
    }
    var lookupMatches: [Record] {
        guard [.find, .history].contains(route.page), searchPath == lookup.path, !deniedSearch.contains(searchPath),
            lookupFailure.isEmpty
        else { return [] }
        return workspace.lookupRows(lookup, results)
    }
    private var browsing = [Route: ([String: String], Record, String)]()
    private var preparing: Task<Void, Never>?
    private var foreground = true
    private var checkingReply = false
    var modelOptions: [Record] = []
    var deniedSearch = Set<String>()
    var companyManuals = ManualPresence.unknown
    var unitLibrary: Route? {
        let source = route.page == .document ? stack.dropLast().last : route
        guard let source, source.page == .library, !source.id.isEmpty else { return nil }
        return source
    }
    var manualAccess: Bool {
        guard let source = unitLibrary else { return true }
        let shelf = workspace.manuals.state
        return shelf.revision > 0 && !shelf.changed.contains(source.id) && source.context == route.context
            && workspace.linkedManual(source) != nil
    }
    var libraryModel: String { route.context.fallback(field("filter")) }
    var libraryRequest: String {
        query(
            "/library/search", [("q", field("q")), ("equipment_model_id", libraryModel), ("kind", field("kind"))])
    }

    private var dirty = false
    var repairPrompt: RepairPrompt {
        RepairPrompt(
            record, offline: workspace.offline, saved: workspace.drafts[route.draft] != nil, saving: dirty,
            failed: draftWriteFailed, drafts: workspace.drafts)
    }
    private(set) var draftWriteFailed = false
    var draftExit: DraftExit?
    private let draftFailureMessage = DraftStrings.noSpace
    private let saveWindow = DraftSaveWindow()
    private var pendingSave: Task<Void, Never>?

    init(workspace: Workspace, specs: [String: UnitSpec]) {
        self.workspace = workspace
        self.specs = specs
        workspace.beforeExpiry = { [weak self] in _ = self?.flush() }
    }

    var user: Record { workspace.profile.obj("user") }
    var company: Record { workspace.profile.obj("tenant") }
    var lead: Bool { ["lead", "admin"].contains(user.str("role")) }
    var zone: TimeZone { TimeZone(identifier: company.str("time_zone")) ?? .gmt }
    var canBack: Bool { stack.count > 1 }
    func format(_ date: String, _ pattern: String = "d MMM yyyy · HH:mm") -> String {
        guard let time = timestamp(date) else { return date }
        return format(time, pattern)
    }
    func format(_ date: Date, _ pattern: String) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = zone
        formatter.dateFormat = pattern
        return formatter.string(from: date)
    }

    func perform(_ action: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        dayCheck = nil
        busy = true
        error = ""
        notice = ""
        reportDelivered = false
        operation = Task {
            defer {
                operation = nil
                transferProgress = ""
                if signedIn && !workspace.signedIn { reset() }
                signedIn = workspace.signedIn
                if workspace.cleanupRequired { locked = true }
                if workspace.updateRequired || !workspace.signedIn { photo = PhotoReview() }
                retrySeconds = workspace.retryIn()
                revision += 1
                busy = false
                if resuming {
                    resuming = false
                    resume()
                } else {
                    followLink()
                }
            }
            do { try await action() } catch is CancellationError { return } catch let issue as ServiceError {
                if issue.retryAfter > 0 && [.start, .edit, .identify].contains(route.page) {
                    actionWait = issue.retryAfter
                    actionDelay = ActionDelay(seconds: actionWait, start: .now)
                    error = CommonStrings.actionPaused
                } else {
                    error = issue.message
                }
            } catch is URLError { error = CommonStrings.connection } catch {
                self.error = CommonStrings.actionFailed
            }
        }
    }

    func start() {
        guard !workspace.origin.isEmpty else { return }
        perform {
            self.locked = true
            try self.workspace.restore()
            self.restored = true
            self.locked = false
            if self.workspace.signedIn { try await self.refresh(restoring: true) }
        }
    }

    private func reset() {
        reportDelivered = false
        dayCheck = nil
        photo = PhotoReview()
        preferredDayJob = ""
        selectDay([:])
        reportLinks = nil
        reportEquipment = [:]
        pendingLink = nil
        showLeaveIssue = false
        showDiscard = false
        competingEdit = [:]
        originalEdit = [:]
        editFailure = ""
        editDeadline = nil
        actionWait = 0
        actionDelay = nil
        devices = DevicePrompt()
        stopTransfer()
        preparing?.cancel()
        browsing = [:]
        deniedSearch = []
        modelOptions = []
        stack = [Route(.day)]
        correction = nil
        editingResult = nil
        inputGeneration += 1
        route = Route(.day)
        pendingSave?.cancel()
        dirty = false
        draftWriteFailed = false
        draftExit = nil
        record = [:]
        currentWork = [:]
        results = [:]
        fields = [:]
        repairSections = RepairSections()
        reportWarnings = []
        focusRequest = ""
        searchPath = ""
    }

    func field(_ name: String) -> String { fields[name]?.trimmed ?? "" }
    func required(_ key: String, _ label: String) throws -> String {
        guard !field(key).isEmpty else { throw ServiceError(CommonStrings.enter(label)) }
        return field(key)
    }
    // A keyboard may deliver its last edit after Clear, navigation or sign-out.
    // Ordinary keystrokes share a generation so rapid typing never drops a character.
    func inputChange(_ name: String) -> (String) -> Void {
        let opened = inputGeneration
        return { [self] text in
            guard opened == inputGeneration else { return }
            if busy && (name == "email" || name == "code") { return }
            if name == "code" { enterCode(text) } else { set(name, text) }
        }
    }

    func clearSearchInput(_ name: String) {
        guard route.searchInput(name) else { return }
        inputGeneration += 1
        set(name, "")
        focusRequest = name
    }

    func set(_ name: String, _ value: String) {
        if !signedIn && (name == "email" || name == "code") && fields[name, default: ""] != value { error = "" }
        if route.page == .repair {
            if fields["_evidence"] == nil { fields["_evidence"] = evidenceKey }
            if fields["_fixCount"] == nil {
                fields["_fixCount"] = repairCount(record).map(String.init) ?? "unknown"
            }
        }
        if route.resetSearch(name) {
            results = [:]
            searchPath = ""
            fields["pageCount"] = ""
            if route.page == .library { fields["manualResult"] = nil }
        }
        if name == "modelQuery" { modelOptions = [] }
        if name == "after", fields[name, default: ""] != value {
            fields["result"] = nil
            fields["confirmAfter"] = nil
        }
        fields[name] = value
        if [.history, .find].contains(route.page) && (name == "q" || name == "assigned") {
            results = [:]
            searchPath = ""
            retryLookup()
        }
        if !reportWarnings.isEmpty {
            reportWarnings = RepairValidation(fields, record, stopped ? nil : evidence, edit: route.page == .edit)
                .updating(reportWarnings)
        }
        if name.hasPrefix("remove") { focusRequest = "" }
        if signedIn && !route.draft.isEmpty {
            dirty = true
            // Only an outstanding timer can extend an existing burst of edits.
            if pendingSave?.isCancelled != false { saveWindow.reset() }
            guard let due = saveWindow.edit(at: .now) else { return }
            pendingSave?.cancel()
            pendingSave = Task { [weak self] in
                try? await Task.sleep(until: due, clock: .continuous)
                guard !Task.isCancelled, let self else { return }
                pendingSave = nil
                flush()
            }
        }
    }

    @discardableResult func flush() -> Bool {
        pendingSave?.cancel()
        guard dirty, !route.draft.isEmpty, workspace.signedIn else { return true }
        do {
            let clear =
                route.page == .edit
                ? !originalEdit.isEmpty && !editChanged
                : route.page == .repair ? emptyRepair(fields) : fields.values.allSatisfy { $0.trimmed.isEmpty }
            try workspace.saveDraft(route.draft, fields: clear ? nil : fields)
            dirty = false
            draftWriteFailed = false
            draftExit = nil
            if error == draftFailureMessage { error = "" }
            return true
        } catch {
            draftWriteFailed = true
            self.error = draftFailureMessage
            return false
        }
    }

    func clearForm() {
        inputGeneration += 1
        pendingSave?.cancel()
        dirty = false
        draftWriteFailed = false
        draftExit = nil
        fields = [:]
        repairSections = RepairSections()
        reportWarnings = []
        focusRequest = ""
        reviewDraft = false
    }

    func loginSubmit() -> () -> Void {
        let opened = inputGeneration
        return { [self] in
            guard opened == inputGeneration else { return }
            login()
        }
    }

    func login(resend: Bool = false) {
        perform { [self] in
            let email = field("email").lowercased()
            let code = codeSent && !resend ? field("code") : ""
            guard email.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]+$"#, options: .regularExpression) != nil else {
                throw ServiceError(SignInStrings.invalidEmail)
            }
            if codeSent && !resend && code.count != 6 { throw ServiceError(SignInStrings.invalidCode) }
            loginTime = Int(Date().timeIntervalSince1970)
            if (code.isEmpty ? resendSeconds : verifySeconds) > 0 { return }
            do { try await workspace.authenticate(email, code: code) } catch let issue as ServiceError {
                let failure = LoginFailure(issue, verifying: !code.isEmpty)
                if failure.seconds > 0 { cooldown(email, failure.seconds, verifying: !code.isEmpty) }
                if failure.rejected {
                    inputGeneration += 1
                    fields["code"] = nil
                    focusRequest = "code"
                }
                self.error = failure.message
                return
            }
            codeSent = code.isEmpty
            if codeSent {
                // Sending or resending starts a new code entry, even for the same address.
                inputGeneration += 1
                cooldown(email, 30)
                fields = ["email": email]
            } else {
                loginLimits = LoginLimits()
                reset()
                try await refresh()
            }
        }
    }

    func logout() {
        perform { [self] in
            signedIn = false
            reset()
            if try await !workspace.signOut() {
                notice = SignInStrings.signedOut
            }
        }
    }

    func refresh(restoring: Bool = false) async throws {
        if route.page == .repair { repairReady = false }
        refreshNumber += 1
        do {
            try await workspace.refreshAccount()
            try await workspace.sync()
        } catch { if !workspace.offline { throw error } }
        if restoring, route == Route(.day), let saved = try? await workspace.savedPersonalDay() {
            set("assigned", "me")
            record = saved
            selectDay(saved)
            if workspace.offline { prepare(saved) } else { dayCheck = refreshNumber }
        } else {
            try await load()
        }
        dayGeneration += 1
    }

    // The view owns this read. Opening a job or refreshing again supersedes
    // it even when the new screen returns to Day before the response arrives.
    func checkSavedDay(_ key: Int) async {
        func showing() -> Bool {
            !Task.isCancelled && dayCheck == key && signedIn && !busy && route == Route(.day)
                && field("assigned") == "me" && !workspace.updateRequired
        }
        guard showing() else { return }
        defer { if !Task.isCancelled && dayCheck == key { dayCheck = nil } }
        do {
            try await workspace.recheckPersonalDay(record, showing: showing) { list in
                record = list
                selectDay(list)
            }
            if showing() { prepare(record) }
        } catch {
            if !workspace.signedIn {
                streamFailed(error)
            } else if showing() {
                self.error = (error as? ServiceError)?.message ?? DayStrings.unavailable
            }
        }
    }

    func pause() {
        foreground = false
        resuming = false
        preparing?.cancel()
        workspace.manuals.stop()
        flush()
        activity += 1
        copyResult = nil
        if route.page == .job { results = [:] }
        if [.plan, .reply, .inbox, .evidence].contains(route.page) { record = [:] }
    }

    func resume() {
        foreground = true
        defer { followLink() }
        if !signedIn { refreshLoginTime() }
        if signedIn {
            refreshDeadlines()
            if busy { resuming = true } else { perform { try await self.refresh() } }
        }
    }

    private func cooldown(_ email: String, _ seconds: Int, verifying: Bool = false) {
        loginTime = Int(Date().timeIntervalSince1970)
        loginLimits.pause(email, verifying: verifying, seconds: seconds, now: loginTime)
    }

    private func refreshLoginTime() {
        loginTime = Int(Date().timeIntervalSince1970)
        if LoginFailure.expired(error, resend: resendSeconds, verify: verifySeconds) { error = "" }
    }

    func enterCode(_ text: String) {
        let code = loginCode(text)
        let changed = code != field("code")
        set("code", code)
        refreshLoginTime()
        if codeSent && changed && code.count == 6 && verifySeconds == 0 { login() }
    }

    private func refreshDeadlines() {
        if let deadline = editDeadline, deadline <= Date() {
            editDeadline = nil
            revision += 1
        }
        if devices.wait > 0 { devices.tick() }
        if let actionDelay {
            actionWait = actionDelay.remaining(at: .now)
            if actionWait == 0 {
                self.actionDelay = nil
                if error == CommonStrings.actionPaused { error = "" }
            }
        }
        retrySeconds = workspace.retryIn()
    }

    func tick(_ seconds: Int) {
        if workspace.cleanupRequired { locked = true }
        guard workspace.signedIn else {
            refreshLoginTime()
            return
        }
        refreshDeadlines()
        if !validSession(workspace.origin, workspace.profile) {
            try? workspace.expireIfNeeded()
            signedIn = false
            reset()
            error = refusal(401, [:])
        } else if foreground && !busy && signedIn {
            if workspace.replayDue {
                replayWaitingWork()
            } else if seconds % 20 == 0 && waitingForReply {
                pollReply()
            } else if seconds % 45 == 0 {
                pollAccount()
            }
        }
    }

    // A newer tap or foreground session owns its own screen. Neither
    // scheduled check should lock the app while waiting for the network.
    private func pollContext() -> () -> Bool {
        let login = workspace.epoch
        let start = revision
        let foregroundSession = activity
        let screen = route
        return { [self] in
            foreground && !busy && activity == foregroundSession && workspace.epoch == login
                && revision == start && route == screen
        }
    }

    private func pollReply() {
        guard !checkingReply else { return }
        checkingReply = true
        let current = pollContext()
        let visit = route.id
        Task { [self] in
            defer { checkingReply = false }
            do {
                let history = try await workspace.loadHelp(visit, while: current)
                guard current() else { return }
                record = history
                try reconcileMessages(history)
            } catch {
                if !workspace.signedIn && signedIn { streamFailed(error) }
                if workspace.updateRequired { photo = PhotoReview() }
                guard current(), workspace.signedIn, !workspace.updateRequired, !(error is CancellationError) else {
                    return
                }
                record = [:]
                self.error = (error as? ServiceError)?.message ?? LeadStrings.checkVisit
            }
        }
    }

    private func pollAccount() {
        let current = pollContext()
        let edits = fields
        Task { [self] in
            do {
                let connected = try await workspace.pollAccount(while: current)
                guard connected, fields == edits else { return }
                perform { [self] in
                    refreshNumber += 1
                    try await load()
                    dayGeneration += 1
                }
            } catch {
                if !workspace.signedIn && signedIn { streamFailed(error) }
                if workspace.updateRequired { photo = PhotoReview() }
            }
        }
    }

    // Automatic retries must not disable the form while a slow request is in flight.
    private func replayWaitingWork() {
        let epoch = workspace.epoch
        let start = route
        let before = workspace.queue
        Task { [self] in
            guard foreground, !busy, epoch == workspace.epoch else { return }
            do { try await workspace.sync(interrupt: false) } catch {
                if !workspace.signedIn && signedIn { streamFailed(error) }
            }
            guard epoch == workspace.epoch else { return }
            retrySeconds = workspace.retryIn()
            revision += 1
            guard foreground, !busy, !workspace.updateRequired,
                before.map({ [$0.id, $0.str("error")] }) != workspace.queue.map({ [$0.id, $0.str("error")] })
            else { return }
            // A confirmed end carries the log. A second, possibly unavailable
            // job read must not block viewing it or starting the next visit.
            if route.page == .job, record.id == route.id,
                before.contains(where: { $0.str("end_job") == route.id && $0.str("path").hasSuffix("/abandon") }),
                let saved = try? workspace.cached(route.path), saved.id == route.id,
                saved.obj("session").str("status") == "abandoned"
            {
                record = jobView(saved, workspace.queue)
                reportLinks = workspace.reportOptions(route.id, offline: workspace.offline)
            } else if [.day, .sync].contains(route.page) || (route == start && [.job, .visit].contains(route.page))
            {
                perform { try await self.load() }
            }
        }
    }

    func streamFailed(_ issue: Error) {
        if !workspace.signedIn {
            signedIn = false
            reset()
            error = refusal(401, [:])
        } else if route.page == .visit, let failure = issue as? ServiceError,
            [403, 404, 410].contains(failure.status)
        {
            record = [:]
            currentWork = [:]
            photo = PhotoReview()
            error = failure.message
        }
    }

    func go(_ page: Page, _ id: String = "", _ context: String = "", _ version: Int = 0) {
        perform { try await self.open(Route(page, id, context, version)) }
    }

    func open(
        _ next: Route, replace: Bool = false, review: RepairStart? = nil, keepParent: Bool = false,
        cachedDay: Bool = false, savedJob: Record? = nil
    ) async throws {
        guard !photo.pending else { throw ServiceError(MediaStrings.reviewPhoto) }
        if next.page == .repair, let item = workspace.corrections(for: next.id).first,
            let job = try? workspace.cached("/jobs/" + next.id),
            job.str("asset_id") == next.context, job.int("version") == next.version
        {
            try await open(Route(.correct, item.id, item.job), replace: replace)
            return
        }
        if let review {
            guard next == review.target, next.version > 0, review.job.obj("asset").id == next.context,
                visitWritable(review.job, review.visit, user.id, workspace.queue),
                acceptedProposal(review.visit) != nil
            else { throw ServiceError(ReportStrings.reviewDiagnosis) }
        }
        guard flush() else { return }
        if [.library, .find, .history].contains(route.page) { browsing[route] = (fields, results, searchPath) }
        if [.day, .profile, .library].contains(next.page) && next.id.isEmpty {
            stack = [next]
        } else if !keepParent, let index = stack.firstIndex(of: next) {
            stack = Array(stack.prefix(index + 1))
        } else {
            if replace && !stack.isEmpty { stack.removeLast() }
            stack.append(next)
        }
        if next != route { editingResult = nil }
        if !next.id.isEmpty || ![Page.day, .library, .profile].contains(next.page) { selectDay([:]) }
        repairReady = false
        inputGeneration += 1
        route = next
        devices.review = nil
        correction = next.page == .correct ? workspace.correction(next.id, job: next.context) : nil
        correctionEpoch = workspace.epoch
        reportLinks = nil
        reportEquipment = [:]
        originalEdit = [:]
        competingEdit = [:]
        editFailure = ""
        editDeadline = nil
        editingPlan = false
        copyResult = nil
        record = [:]
        currentWork = [:]
        results = [:]
        searchPath = ""
        browsing = browsing.filter { stack.contains($0.key) }
        modelOptions = []
        repairSections = RepairSections()
        reportWarnings = []
        focusRequest = ""
        if let review { _ = try await workspace.resumePlanRepair(next, review.job) }
        fields = workspace.drafts[next.draft] as? [String: String] ?? [:]
        if next.page == .identify || next.page == .new { fields = workspace.refreshSiteChoice(fields) }
        if let previous = browsing[next] {
            fields = previous.0
            searchPath = previous.2
            if deniedSearch.contains(searchPath) {
                results = deniedResults
            } else {
                results = try workspace.restored(searchPath, previous.1)
            }
        }
        if let review {
            record = review.job
            try await prepareReport(acceptedVisit: review.visit)
        } else if let savedJob, next == Route(.job, savedJob.id) {
            record = jobView(savedJob, workspace.queue)
        } else if cachedDay && next == Route(.day) {
            // A queued action has already committed. Show the journal and
            // saved directory immediately, even on a slow connection.
            record = try workspace.cached(dayPath).adding(["saved": true])
            selectDay(record)
        } else {
            try await load()
        }
    }

    func saveCorrection() async throws {
        guard let item = correction, route == Route(.correct, item.id, item.job) else {
            throw ServiceError(ReportStrings.reviewUnsent)
        }
        let result = field("result")
        let row = try workspace.correct(item, correctionEpoch, result, field(result))
        correction = nil
        clearForm()
        if workspace.offline {
            notice = SyncStrings.saved
            try await open(Route(.sync, row.id), replace: true)
        } else {
            try await finishSave([row], Route(.report, row.obj("body").obj("fix_record").id))
        }
    }

    func leaveIssue(discard: Bool) {
        showLeaveIssue = false
        perform { [self] in
            if discard {
                try workspace.saveDraft(route.draft, fields: nil)
                clearForm()
            }
            try await open(stack.dropLast().last ?? Route(.day))
        }
    }

    func reviewDraftExit() {
        guard route.canReviewFailedDraft, draftWriteFailed, signedIn, workspace.signedIn,
            !busy, !locked, !workspace.updateRequired
        else { return }
        pendingSave?.cancel()
        draftExit = DraftExit(route: route, fields: fields, epoch: workspace.epoch)
    }

    // Leaving discards only the unsaved edit in this form. The prior draft
    // belongs to the journal and must survive a full disk or a retry.
    @discardableResult func leaveFailedDraft(_ review: DraftExit) -> Bool {
        guard draftWriteFailed, !busy, signedIn, workspace.signedIn, !locked, !workspace.updateRequired,
            review.matches(route, fields, epoch: workspace.epoch)
        else { return false }
        let parent = stack.dropLast().last ?? Route(.day)
        clearForm()
        perform { try await self.open(parent) }
        return true
    }

    func back() {
        if photo.pending { return }
        if busy {
            stopTransfer()
            return
        }
        if devices.review != nil {
            devices.review = nil
            error = ""
            notice = ""
            return
        }
        if closeCorrection() { return }
        if route.page == .new && field("siteMode") == "find" {
            cancelJobSiteSearch()
            return
        }
        if route.page == .identify && results.flag("unit_match") {
            results = [:]
            return
        }
        if route.canReviewFailedDraft && (draftWriteFailed || !flush()) {
            reviewDraftExit()
            return
        }
        if route.page == .start, issueChanged {
            showLeaveIssue = true
            return
        }
        if editChanged && editProblem.isEmpty {
            showDiscard = true
            return
        }
        if codeSent {
            inputGeneration += 1
            codeSent = false
            fields = ["email": field("email")]
            focusRequest = ""
            error = ""
        } else if signedIn {
            perform { try await self.open(self.stack.dropLast().last ?? Route(.day)) }
        }
    }

    func load() async throws {
        if route.page == .repair { repairReady = false }
        if route.page == .day {
            searchPath = ""
            try await loadDay(append: false, prepare: prepare)
            return
        }
        let path = route.path
        if path.isEmpty {
            if route.id.isEmpty && [Page.library, .profile].contains(route.page) {
                selectDay((try? workspace.cached(dayPath)) ?? [:])
            }
            if route.page == .library {
                let shelf = workspace.manuals
                companyManuals = .unknown
                try await shelf.load()
                if route.id.isEmpty && shelf.state.index.byID.isEmpty {
                    companyManuals = try await workspace.checkManualPresence()
                }
                if shelf.assigned.isEmpty { prepare(try workspace.cached(dayPath)) }
                if !workspace.offline, let unit = workspace.linkedManual(route) { saveManuals(unit) }
            } else if [.history, .find].contains(route.page) {
                if fields["assigned"] == nil {
                    fields["assigned"] = lead && route.context == "anyone" ? "anyone" : "me"
                    if route.page == .find { focusRequest = "q" }
                }
                retryLookup()
            }
            return
        }
        if route.page == .document {
            guard manualAccess else {
                record = [:]
                return
            }
            do {
                let page = try await workspace.manuals.page(route.id, workspace)
                record = manualAccess ? page : [:]
            } catch {
                record = [:]
                throw error
            }
            return
        }
        if route.page == .job || route.page == .plan {
            results = [:]
            copyResult = nil
            if route.page == .plan {
                checkingPlan = true
                editingPlan = false
                record = [:]
                defer { checkingPlan = false }
                record = try await loadPlan(route.id, local: workspace.cached("/jobs/" + route.id))
                reviewDraft = planFields.contains { !field($0).isEmpty }
                return
            }
        }
        if [.reply, .inbox, .evidence].contains(route.page) && !lead {
            throw ServiceError(refusal(403, [:]), status: 403)
        }
        let cacheable = ![Page.devices, .reply, .inbox, .evidence].contains(route.page)
        if (!cacheable && devices.review == nil) || route.page == .help { record = [:] }
        let isJob = [Page.job, .start, .repair, .identify].contains(route.page)
        let pending =
            isJob && workspace.queue.contains { $0.str("path") == "/v1/jobs" && $0.obj("body").id == route.id }
        let fromServer: Record
        do {
            if [.visit, .reading].contains(route.page) {
                // Preserve the mounted recorder and its unsent take during a
                // same-visit refresh. A new route already cleared currentWork.
                do {
                    let job = try await workspace.get("/jobs/" + route.context)
                    guard !job.id.isEmpty, job.id == route.context else {
                        throw ServiceError(JobStrings.returnToJob)
                    }
                    currentWork = job
                    // Lock a superseded check even if the subsequent visit read fails.
                    record = keepingSteps(record, job.obj("session"))
                } catch {
                    currentWork = [:]
                    record = [:]
                    throw error
                }
            }
            if pending {
                fromServer = ["id": route.id]
            } else if route.page == .help {
                fromServer = try await workspace.loadHelp(route.id)
            } else if route.page == .edit || route.page == .report {
                let id = route.id
                fromServer = try await workspace.get(path, save: cacheable) { [workspace] row in
                    workspace.readableReport(row, id)
                }
                guard workspace.readableReport(fromServer, id) else {
                    throw ServiceError(ReportStrings.unavailable, status: 403)
                }
            } else {
                fromServer = try await workspace.get(path, save: cacheable)
            }
        } catch {
            if let failure = error as? ServiceError, [403, 404, 410].contains(failure.status) {
                devices.review = nil
                currentWork = [:]
                record = [:]
                results = [:]
                reportLinks = nil
                reportEquipment = [:]
                competingEdit = [:]
                photo = PhotoReview()
            }
            throw error
        }
        if let selected = devices.review, workspace.deviceReview(fromServer, selected.target.id) != selected {
            devices.review = nil
            notice = DevicesStrings.listChanged
        }
        let detail = [Page.report, .edit, .log, .unit, .job, .visit, .reading, .evidence].contains(route.page)
        guard
            (!detail && (fromServer.id.isEmpty || route.id.isEmpty))
                || (!route.id.isEmpty && route.id == fromServer.id),
            route.page != .log || (!route.context.isEmpty && fromServer.str("job_id") == route.context)
        else {
            record = [:]
            results = [:]
            throw ServiceError(JobStrings.wrongVisit)
        }
        if route.page == .log {
            currentWork = (try? workspace.cached("/jobs/" + route.context)) ?? [:]
        }
        var data = isJob ? jobView(fromServer, workspace.queue) : fromServer
        if route.page == .job {
            reportLinks = workspace.reportOptions(route.id, offline: workspace.offline || data.flag("saved"))
        }
        if route.page == .report {
            let parent = data.str("job_id")
            reportLinks = workspace.reportOptions(parent, data, offline: workspace.offline || data.flag("saved"))
            if !route.context.isEmpty && (route.context != parent || reportLinks?.source == nil) {
                record = [:]
                results = [:]
                reportLinks = nil
                throw ServiceError(JobStrings.originalUnitChanged)
            }
            if let source = reportLinks?.source, let verified = source.verified(data, workspace.profile) {
                data = verified
            }
        }
        if route.page == .repair, flush(), let resumed = try await workspace.resumePlanRepair(route, data) {
            try await open(resumed, replace: true)
            return
        }
        // A queued first selection has a known next version. Keep this change
        // local to the form so sync and all other actions use the real version.
        let initialRepair =
            route.page == .repair && data.flag("pending") && workspace.firstUnitRepairRoute(data) == route
        if initialRepair {
            data["version"] = route.version
            data["assigned_to"] = user.id
        }
        if route.page == .repair && !initialRepair, let review = workspace.earlierRepair(route) {
            guard flush() else { return }
            let selected = route
            fields = [:]
            results = [:]
            record = [:]
            let visit = data.obj("session")
            if review.sameUnit && validReportSession(visit.id)
                && ["active", "concluded"].contains(visit.str("status"))
            {
                _ = try await workspace.get("/sessions/" + visit.id)
            }
            guard selected == route, workspace.earlierRepair(selected) != nil else {
                throw ServiceError(JobStrings.visitChanged)
            }
            record = data
            return
        }
        if [.start, .identify, .repair].contains(route.page)
            && !(pending && route.page == .identify && data.flag("can_identify"))
        {
            let comparing =
                route.page == .start && ["active", "concluded"].contains(data.obj("session").str("status"))
            guard
                (initialRepair || assignedWork(data, user.id))
                    && (comparing || data.int("version") == route.version)
                    && (route.page == .identify
                        || data.str("asset_id") == route.context && data.obj("asset").id == route.context)
            else {
                record = [:]
                results = [:]
                throw ServiceError(JobStrings.assignmentChanged)
            }
        }
        if route.page == .edit, workspace.newerReport(data, record) { competingEdit = data }
        record = data
        if route.page == .visit && visitWritable(currentWork, data, user.id, workspace.queue) {
            preferredDayJob = route.context
        }
        if route.page == .help || route.page == .reply { try reconcileMessages(data) }
        if route.page == .visit && visitWritable(currentWork, data, user.id, workspace.queue) && !workspace.offline
        {
            do { _ = try await workspace.get(path + "/help") } catch {
                if !workspace.signedIn || workspace.updateRequired { throw error }
            }
        }
        if data.flag("pending") && !initialRepair && ![Page.job, .identify].contains(route.page) {
            record = [:]
            throw ServiceError(JobStrings.syncRequired)
        }
        if [.edit, .report, .repair].contains(route.page) {
            copyResult = nil
            try await prepareReport()
        }
        if route.page == .start {
            results = [:]
            let session = data.obj("session")
            if ["active", "concluded"].contains(session.str("status")) { try await loadComparison(session.id) }
        }
        if route.page == .job && workspace.planRoute(data, route.id) != nil {
            checkingPlan = true
            defer { checkingPlan = false }
            do { results = try await loadPlan(route.id, local: data) } catch {
                if !workspace.signedIn || workspace.updateRequired { throw error }
            }
        }
    }

    private var deniedResults: Record {
        route.page == .library ? [:] : ["items": [Record]()]
    }

    func retryLookup() {
        lookupAttempt += 1
        lookupFailure = ""
        checkingJobs = lookup.valid
    }

    func findJobs(_ key: JobLookup) async {
        func showing() -> Bool {
            !Task.isCancelled && signedIn && [.find, .history].contains(route.page) && key == lookup
        }
        guard showing(), key.valid else { return }
        checkingJobs = true
        defer { if showing() { checkingJobs = false } }
        do {
            let page = try await workspace.lookupJobs(key) { [self] page in
                guard showing(), !deniedSearch.contains(key.path), results["items"] == nil else { return }
                searchPath = key.path
                results = page
            }
            guard showing() else { return }
            searchPath = key.path
            deniedSearch.remove(key.path)
            results = page
        } catch {
            if !workspace.signedIn {
                streamFailed(error)
                return
            }
            guard showing() else { return }
            if let issue = error as? ServiceError, [403, 404, 410].contains(issue.status) {
                deniedSearch.insert(key.path)
            }
            results = [:]
            searchPath = key.path
            lookupFailure = (error as? ServiceError)?.message ?? JobStrings.searchFailed
        }
    }

    func moreJobs() {
        let key = lookup
        guard !checkingJobs, key.valid, searchPath == key.path, !deniedSearch.contains(key.path) else { return }
        perform { [self] in
            do {
                let page = try await workspace.appendJobs(key, results)
                guard key == lookup, key.path == searchPath else { return }
                results = page
            } catch let error as ServiceError where [403, 404, 410].contains(error.status) {
                deniedSearch.insert(key.path)
                if key == lookup {
                    results = [:]
                    lookupFailure = error.message
                }
            }
        }
    }

    func search(_ path: String, append: Bool = false) {
        perform { [self] in
            if route.page == .day {
                searchPath = ""
                try await loadDay(append: append, prepare: prepare, request: path)
                return
            }
            if route.page == .library
                && (!manualAccess || !field("document").isEmpty || !validManualQuery(field("q")))
            {
                results = [:]
                return
            }
            let base = append ? searchPath : path
            if route.page == .identify, ["/sites", "/assets"].contains(ReadFilter(base).path) {
                searchPath = base
                if !append { results = [:] }
                do {
                    results = try await workspace.directoryPage(base, previous: results)
                } catch let failure as ServiceError where [403, 404, 410].contains(failure.status) {
                    results = [:]
                    throw failure
                }
                return
            }
            let request =
                append ? searchPath + "&" + query("", [("cursor", results.str("next_cursor"))]).dropFirst() : path
            let data: Record
            do {
                data = try await workspace.get(request)
                if route.page == .library && data.str("equipment_model_id") != libraryModel {
                    throw ServiceError(JobStrings.wrongModel)
                }
                deniedSearch.remove(base)
            } catch {
                if let e = error as? ServiceError, [403, 404, 410].contains(e.status) { deniedSearch.insert(base) }
                searchPath = base
                results = deniedSearch.contains(base) ? deniedResults : [:]
                throw error
            }
            if append {
                let previous = try workspace.restored(base, results)
                results = data.adding(["items": previous.rows("items") + data.rows("items")])
            } else {
                results = data
                searchPath = path
            }
        }
    }

    func more() {
        perform { [self] in
            if route.page == .day {
                searchPath = ""
                try await loadDay(append: true, prepare: prepare)
                return
            }
            let path = route.path + "&" + query("", [("cursor", record.str("next_cursor"))]).dropFirst()
            let data = try await workspace.get(path)
            record = data.adding(["items": record.rows("items") + data.rows("items")])
        }
    }

    func save(_ rows: [Record], _ destination: Route) async throws {
        let keep =
            route.page == .reading
            ? fields : route.page == .visit && rows.count == 1 ? remainingVisitFields(fields, rows[0]) : [:]
        try workspace.enqueue(rows, draft: route.draft, retaining: keep.isEmpty ? nil : keep)
        clearForm()
        try await finishSave(rows, destination)
    }

    func finishSave(_ rows: [Record], _ destination: Route) async throws {
        do { try await workspace.sync(interrupt: false) } catch {
            if !workspace.signedIn || workspace.updateRequired { throw error }
        }
        let ids = Set(rows.map(\.id))
        let waiting = workspace.queue.filter { ids.contains($0.id) }
        if let refused = waiting.first(where: { $0["error"] != nil }) {
            try await open(Route(.sync, refused.id), replace: destination.page == .report)
            return
        }
        notice =
            waiting.isEmpty
            ? CommonStrings.saved
            : waiting.allSatisfy({ $0["speech_after"] != nil })
                ? MediaStrings.waiting : SyncStrings.saved
        let receipt = destination.page == .report ? waiting.first.map { Route(.sync, $0.id) } : nil
        try await open(receipt ?? destination, replace: true)
        if route == destination, deliveredReport(route, record, rows, waiting: !waiting.isEmpty) {
            notice = ""
            reportDelivered = true
        }
    }

    func submit(_ row: Record, _ destination: Route? = nil) {
        perform { try await self.save([row], destination ?? self.route) }
    }

    private func prepare(_ list: Record) {
        let shelf = workspace.manuals
        let units = manualAssignments(list.rows("items"), user.id)
        if units == shelf.assigned && preparing != nil { return }
        preparing?.cancel()
        shelf.assigned = units
        guard foreground, !units.isEmpty else {
            preparing = nil
            return
        }
        preparing = Task { [self] in
            defer { if !Task.isCancelled { preparing = nil } }
            do { try await shelf.load() } catch { return }
            var started = false
            for unit in units where !shelf.state.recent(unit.model) {
                if started { try? await Task.sleep(for: .seconds(1)) }
                guard !Task.isCancelled, foreground, !workspace.offline, workspace.signedIn,
                    !workspace.updateRequired, shelf === workspace.manuals, units == shelf.assigned
                else { return }
                started = true
                do { try await shelf.fetch(unit, workspace) } catch {
                    if !workspace.signedIn {
                        streamFailed(error)
                        return
                    }
                }
            }
        }
    }

    func saveManuals(_ unit: ManualUnit) {
        guard foreground else { return }
        let shelf = workspace.manuals
        Task { [self] in
            guard foreground, shelf === workspace.manuals else { return }
            do { try await shelf.fetch(unit, workspace) } catch { if !workspace.signedIn { streamFailed(error) } }
        }
    }

    func otherModels() {
        perform { [self] in
            let data = try await workspace.get(
                query("/equipment-models", [("q", field("modelQuery"))]), save: false)
            modelOptions = data.rows("items")
            if modelOptions.isEmpty { notice = JobStrings.noModels }
        }
    }
    func clearManualSearch() {
        guard route.page == .library else { return }
        clearSearchInput("q")
        for name in ["kind", "document", "jump"] { set(name, "") }
    }

    func turnPage(_ id: String) {
        perform { [self] in try await open(Route(.document, id, route.context), replace: true) }
    }
}
