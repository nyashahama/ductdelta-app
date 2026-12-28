import SwiftUI

private struct FontLicense: View {
    @State private var reading = false
    private static let license = Bundle.main.url(forResource: "LICENSE", withExtension: "txt")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }

    var body: some View {
        link(reading ? AccountStrings.hideFontLicense : AccountStrings.fontLicense, "doc.text") { reading.toggle() }
        if reading {
            copy(Self.license ?? AccountStrings.licenseSummary, .ink, 15)
                .textSelection(.enabled)
        }
    }
}

extension CheckCorrection {
    fileprivate var assignmentLabel: String {
        [site, serial.isEmpty ? "" : UnitStrings.shortSerial(serial)].joinedNonEmpty()
            .fallback(session.isEmpty ? ReportStrings.job : ReportStrings.diagnosis)
    }
}

private struct QueuedReportPreview: View {
    let m: FieldModel
    let report: QueuedReport
    @State private var result = ""

    var body: some View {
        copy(ReportStrings.waiting)
        copy(report.office, .ink).textSelection(.enabled)
        action(ReportStrings.copyOffice, primary: false, symbol: "doc.on.doc", enabled: !m.busy) {
            guard m.route.page == .sync, !m.locked, !m.busy,
                let text = m.workspace.queuedOffice(report, m.specs)
            else {
                result = ReportStrings.changed
                return
            }
            result = copyLocally(text) ? ReportStrings.copied : ReportStrings.selectOffice
        }
        if !result.isEmpty { copy(result, .cobalt, 16, true) }
    }
}

extension FieldScreen {
    @ViewBuilder private var signedInDevices: some View {
        if let review = m.devices.review {
            let button = RetryAction(DevicesStrings.confirm, wait: m.devices.wait, enabled: !workspace.offline)
            heading(DevicesStrings.signOutQuestion, 26)
            panel {
                copy(review.target.name, .ink, 18, true)
                copy(m.deviceDetail(review.target))
            }
            copy(DevicesStrings.signOutInfo)
            if workspace.offline { warning(DevicesStrings.reconnect) }
            action(button.label, danger: true, enabled: button.enabled) { m.signOutDevice(review) }
            action(DevicesStrings.keepSignedIn, primary: false) { m.back() }
        } else if let rows = deviceRows(data), let mine = rows.first {
            panel {
                kicker(DevicesStrings.thisDevice)
                copy(mine.name, .ink, 18, true)
                copy(m.deviceDetail(mine))
            }
            if rows.count > 1 {
                heading(DevicesStrings.others, 22)
                copy(DevicesStrings.select)
                ForEach(rows.dropFirst()) { device in
                    link(device.name, nil, m.deviceDetail(device)) { m.selectDevice(device.id) }
                }
            } else {
                copy(DevicesStrings.onlyDevice)
            }
        } else {
            warning(DevicesStrings.unverified)
            action(CommonStrings.tryAgain) { m.perform { try await m.load() } }
        }
    }

    @ViewBuilder var profile: some View {
        let pending = workspace.counts.summary
        switch route.page {
        case .profile:
            heading(Page.profile.title, 30)
            panel(.navy) {
                HStack(spacing: 12) {
                    technicianBadge.accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        kicker(m.company.str("name"), .accentMint)
                        heading(m.user.str("name"), 23, .white)
                    }
                }
                copy([m.user.str("email"), m.user.str("role").words].joinedNonEmpty(), .white)
            }
            previousWork
            unsentReports
            syncStatus
            link(Page.drafts.title, "pencil") { m.go(.drafts) }
            link(AccountStrings.history, "calendar") { m.go(.history) }
            if m.lead { link(Page.inbox.title, "envelope") { m.go(.inbox) } }
            link(AccountStrings.manuals, "book") { m.go(.library) }
            link(Page.devices.title, "lock") { m.go(.devices) }
            link(Page.account.title, "info.circle") { m.go(.account) }
            link(Page.signOut.title, "rectangle.portrait.and.arrow.right", danger: true) { m.go(.signOut) }
        case .account:
            heading(AccountStrings.appName)
            copy(
                AccountStrings.iOS(
                    Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
            )
            if let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String {
                copy(AccountStrings.buildNumber(build))
            }
            copy([m.company.str("name"), m.zone.identifier, m.company.str("unit_system").words].joinedNonEmpty())
            copy(workspace.origin)
            DataUse()
            FontLicense()
        case .signOut:
            heading(AccountStrings.signOutQuestion)
            copy(pending)
            previousWork
            if let risk = workspace.counts.signOutWarning {
                warning(risk)
                if !workspace.queue.isEmpty {
                    action(AccountStrings.checkSync) { m.perform { try await m.open(Route(.sync), replace: true) } }
                }
                if !workspace.drafts.isEmpty {
                    action(Page.drafts.title, primary: workspace.queue.isEmpty) {
                        m.perform { try await m.open(Route(.drafts), replace: true) }
                    }
                }
            }
            Confirm(
                Page.signOut.title, AccountStrings.signOutWarning, danger: true,
                m.logout)
        case .devices:
            signedInDevices
        case .drafts:
            let choices = workspace.draftChoices(m.zone)
            previousWork
            if workspace.drafts.isEmpty && workspace.earlierClear { copy(DraftStrings.empty) }
            ForEach(orderedDraftKeys(workspace.drafts), id: \.self) { key in
                if key.hasPrefix("earlier:") {
                    let note = EarlierNote(workspace.drafts.obj(key))
                    panel {
                        kicker(DraftStrings.earlier)
                        DisclosureGroup(note.title) {
                            copy(note.text, .ink).textSelection(.enabled)
                            if note.canCopy { CopyButton(DraftStrings.copy, note.text) }
                            if let snapshot = workspace.recovery(key) {
                                Confirm(
                                    DraftStrings.resume,
                                    DraftStrings.copyQuestion
                                ) {
                                    m.perform {
                                        let target = try await workspace.recoverNote(snapshot, m.specs)
                                        try await m.open(target)
                                    }
                                }
                            }
                            discardControl(key, note.title, earlier: true)
                        }
                    }
                } else if let choice = choices[key] {
                    panel {
                        if let target = choice.route {
                            link(
                                choice.title,
                                target.page == .job ? "doc.text" : "pencil", choice.detail
                            ) {
                                m.perform { try await m.open(target) }
                            }
                        } else {
                            warning(choice.detail)
                        }
                        discardControl(key, choice.removalContext)
                    }
                }
            }
        case .sync: sync
        case .correct: correctServiceCheck
        default: EmptyView()
        }
    }

    @ViewBuilder private func discardControl(_ key: String, _ context: String, earlier: Bool = false) -> some View {
        if let review = workspace.draftRemoval(key) {
            Confirm(
                earlier ? DraftStrings.discardEarlier : DraftStrings.discard, DraftStrings.discardQuestion,
                danger: true, removalContext: context
            ) {
                m.perform { try workspace.discardDraft(review) }
            }.id(review).id(context)
        }
    }

    @ViewBuilder var unsentReports: some View {
        ForEach(workspace.corrections(), id: \.id) { item in
            link(ReportStrings.openUnsent, "doc.text", item.assignmentLabel) { m.go(.correct, item.id, item.job) }
        }
    }

    @ViewBuilder private var correctServiceCheck: some View {
        if let item = m.correction, item.id == route.id, item.job == route.context {
            heading(ReportStrings.correctCheck)
            panel {
                kicker(ReportStrings.original)
                copy(item.assignmentLabel, .ink, 18, true)
                copy(item.text, .ink).textSelection(.enabled)
                CopyButton(ReportStrings.copy, item.text)
                if !item.session.isEmpty {
                    link(Page.log.title, "list.bullet") { m.go(.log, item.session, item.job) }
                }
            }
            let result = field("result")
            let check = singleLine(field(result))
            let tooLong = check.unicodeScalars.count > 500
            let valid = !tooLong && !check.utf8.contains(0) && verificationAllowed(result, check)
            let save = workspace.offline ? ReportStrings.saveOffline : ReportStrings.saveAndClose
            heading(ReportStrings.service, 21)
            copy(ReportStrings.chooseAgain)
            options(serviceResults, result) { set("result", $0) }
            if result == "restored" {
                input("restored", ReportStrings.verify, ReportStrings.test, lines: 2)
            }
            if result == "unverified" { input("unverified", ReportStrings.reason, lines: 2) }
            if tooLong {
                warning(ReportStrings.checkTooLong)
            } else if !check.isEmpty && !valid {
                warning(
                    result == "restored"
                        ? ReportStrings.describeTest
                        : ReportStrings.explainMissing)
            }
            if valid {
                Confirm(
                    save,
                    ReportStrings.replaceCheck
                ) {
                    m.perform { try await m.saveCorrection() }
                }
            } else {
                action(save, enabled: false) {}
            }
        } else {
            warning(ReportStrings.cannotCorrect)
            link(AccountStrings.checkSync, "arrow.triangle.2.circlepath") { m.go(.sync) }
        }
        action(CommonStrings.cancel, primary: false) { m.back() }
    }

    var technicianBadge: some View {
        let initials = technicianInitials(m.user.str("name"))
        return ZStack {
            Circle().fill(Color.sky)
            if initials.isEmpty {
                Image(systemName: "person").foregroundStyle(Color.onSecondary)
            } else {
                Text(initials).font(.custom("Geist-SemiBold", size: 18))
                    .lineLimit(1).minimumScaleFactor(0.55).foregroundStyle(Color.onSecondary)
                    .padding(3).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            }
        }.frame(width: 48, height: 48)
    }

    private func syncNumber(_ title: String, _ count: Int, danger: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            heading(String(count), 23, danger ? .danger : .ink)
            copy(title, danger ? .danger : .muted, 14, true)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    var syncStatus: some View {
        let counts = workspace.counts
        return Button {
            m.go(.sync)
        } label: {
            panel(.mist) {
                HStack {
                    kicker(workspace.offline ? SyncStrings.offlineTitle : Page.sync.title)
                    Image(systemName: "chevron.right").foregroundStyle(Color.ink)
                }
                HStack(alignment: .top, spacing: 9) {
                    syncNumber(SyncStrings.waiting, counts.waiting)
                    syncNumber(SyncStrings.attention, counts.attention, danger: counts.attention > 0)
                    syncNumber(SyncStrings.drafts, counts.drafts)
                }
            }
        }.buttonStyle(.plain).accessibilityLabel(workspace.offline ? SyncStrings.offlineStatus : SyncStrings.status)
            .accessibilityValue(counts.summary)
    }

    @ViewBuilder var previousWork: some View {
        if workspace.unscopedEarlier {
            warning(
                UpgradeStrings.unknownServer
            )
        }
        if !workspace.moveProblem.isEmpty { warning(workspace.moveProblem) }
        if !workspace.earlierClear && workspace.previous == nil {
            if workspace.moveProblem.isEmpty && !workspace.unscopedEarlier {
                copy(UpgradeStrings.reconnect)
            }
            action(UpgradeStrings.check, primary: false) { m.perform { try await workspace.retryEarlier() } }
        }
        if let previous = workspace.previous {
            panel {
                kicker(UpgradeStrings.version)
                heading(UpgradeStrings.heading, 21)
                let changes = SyncStrings.changes(previous.changes.count)
                let drafts = SyncStrings.draftsCount(previous.notes.count)
                let captures = SyncStrings.attachments(previous.files.count)
                copy([changes, drafts, captures].joinedNonEmpty())
                copy(UpgradeStrings.review)
                Confirm(
                    UpgradeStrings.move,
                    UpgradeStrings.confirm
                ) {
                    m.perform {
                        try await workspace.moveEarlier()
                        try await m.open(Route(.sync))
                        try await m.refresh()
                    }
                }
            }
        }
    }

    @ViewBuilder var sync: some View {
        let groups = Dictionary(grouping: workspace.queue) { $0.str("resource_id") }
        let labels = workspace.queueLabels(m.zone)
        let selection = workspace.syncSelection(route.id)
        let selected = workspace.queue.first { $0.id == selection }?.str("resource_id")
        var visited = Set<String>()
        let pending = workspace.queue.map { $0.str("resource_id") }.filter { visited.insert($0).inserted }
        let keys = pending.filter { $0 == selected } + pending.filter { $0 != selected }
        previousWork
        let failed = workspace.queue.filter { $0["error"] != nil }.count
        if workspace.earlierClear || !workspace.queue.isEmpty {
            heading(
                failed > 0
                    ? SyncStrings.issues(failed)
                    : workspace.waitingOnSpeech
                        ? SyncStrings.recordings
                        : workspace.queue.isEmpty
                            ? SyncStrings.sent : SyncStrings.waitingCount(workspace.queue.count))
        }
        if !workspace.drafts.isEmpty {
            link(Page.drafts.title, "pencil", String(workspace.drafts.count)) { m.go(.drafts) }
        }
        copy(
            workspace.offline
                ? SyncStrings.offline : SyncStrings.connected(m.company.str("name")))
        if !workspace.lastSync.isEmpty { copy(SyncStrings.sentAt(m.format(workspace.lastSync)), .muted, 15) }
        if m.retrySeconds > 0 { warning(SyncStrings.retryAfter(m.retrySeconds)) }
        if workspace.counts.waiting > 0 {
            action(SyncStrings.now, symbol: "arrow.clockwise", enabled: m.retrySeconds == 0) {
                m.perform {
                    try workspace.retrySpeech()
                    try await m.refresh()
                }
            }
        }
        ForEach(keys, id: \.self) { key in
            let rows = groups[key] ?? []
            let group = rows.filter { $0.id == selection } + rows.filter { $0.id != selection }
            let snapshot = workspace.queueReview(key)
            let discard = rows.first(where: { $0["error"] != nil }).flatMap { workspace.refusedEvent($0) }
            panel {
                if let match = workspace.unitReplacement(key) {
                    MatchingUnit(m: m, review: match).id(match.approval)
                }
                ForEach(group, id: \.id) { change in
                    if let label = labels[change.id] { syncRow(change, key, discard, label, snapshot) }
                }
                if let snapshot, snapshot.heldReport.isEmpty, discard == nil, let first = group.first,
                    let label = labels[first.id],
                    !group.contains(where: { refusedCancellation($0, key) || repairConflict($0) != nil })
                {
                    Confirm(
                        snapshot.title, snapshot.consequences, danger: true,
                        removalContext: snapshot.removalContext(label)
                    ) {
                        m.perform { try workspace.discard(snapshot) }
                    }.id(snapshot).id(label)
                }
            }
        }
    }

    @ViewBuilder func syncRow(
        _ change: Record, _ resource: String, _ discard: RefusedEvent?, _ label: QueueLabel,
        _ snapshot: QueueReview?
    ) -> some View {
        let body = change.obj("body")
        let contents = body.adding(body.obj("payload")).adding(body.obj("fix_record"))
        let last = change.str("path").components(separatedBy: "/").last ?? ""
        let failed = change["error"] != nil
        let pending = change.flag("awaiting_confirmation") ? SyncStrings.awaiting : SyncStrings.queued
        kicker(failed ? SyncStrings.attention : pending, failed ? .danger : .cobalt)
        let review = conflictReview(change)
        let ending = EndRequest(change)
        let closing = last == "close" && change.str("method") == "POST" && body["fix_record"] != nil
        VStack(alignment: .leading, spacing: 4) {
            copy(label.title, .ink, 18, true)
            if !label.assignment.isEmpty { copy(label.assignment, .ink, 16, true) }
            if !label.saved.isEmpty { copy(label.saved, .muted, 15) }
        }.accessibilityElement(children: .combine).accessibilityLabel(label.summary)
        if refusedCancellation(change, resource) {
            Confirm(
                SyncStrings.dismissCancellation, SyncStrings.confirmDismiss,
                danger: true
            ) {
                m.perform { try workspace.dismissCancellation(change.id, resource) }
            }
        }
        if change["existing_unit"] == nil && (change.str("blob") == "photo" || change["capture_issue"] != nil) {
            SavedUpload(m: m, row: change, snapshot: snapshot).id(snapshot).id(change.id)
        }
        if change["speech_after"] != nil { copy(SyncStrings.transcriptPending) }
        if let snapshot, snapshot.heldReport == change.id {
            WaitingReport(m: m, row: change, snapshot: snapshot).id(snapshot)
        } else if let review {
            let generation = workspace.epoch
            let refused = refusedCheck(change)
            let item = refused ? workspace.correction(change.id) : nil
            if let item { copy(item.assignmentLabel, .ink, 17, true) }
            let comparison = workspace.repairComparison(change)
            let refusedClose = closing && change.int("status") == 409
            if let comparison {
                warning(comparison.message, danger: true)
                panel(.sky) {
                    kicker(ReportStrings.confirmedReport)
                    copy(m.format(comparison.confirmed, "d MMM yyyy · HH:mm:ss"), .ink, 15)
                    copy(comparison.cause, .ink, 17, true)
                    copy(comparison.action, .ink)
                }
                kicker(ReportStrings.unsent)
            } else if refusedClose {
                warning(
                    ReportStrings.checkWorkOrder,
                    danger: true)
            } else if change["capture_issue"] == nil {
                warning(change.str("error"), danger: true)
            }
            if let item {
                action(ReportStrings.correctCheck, symbol: "pencil") { m.go(.correct, item.id, item.job) }
            } else if refused {
                copy(ReportStrings.unmatched)
            }
            if review.text != review.title {
                copy(review.text, .ink).textSelection(.enabled)
                if let ending, !ending.note.trimmed.isEmpty {
                    CopyButton(ReportStrings.copyEndNote, ending.note)
                } else {
                    CopyButton(refusedClose ? ReportStrings.copyUnsent : ReportStrings.copyDetails, review.text)
                }
            }
            if !refused && review.canRecover && change["existing_unit"] == nil {
                Confirm(
                    SyncStrings.moveToDraft,
                    SyncStrings.confirmMove
                ) {
                    m.perform {
                        let target = try await workspace.recoverChange(change, generation: generation)
                        try await m.open(target, replace: true)
                    }
                }
            }
            if !review.report.isEmpty {
                link(ReportStrings.reviewReport, "doc.text") { m.go(.report, review.report) }
            }
            if let comparison {
                link(ReportStrings.viewJob, "briefcase") { m.go(.job, comparison.job) }
            } else if !review.job.isEmpty && !refusedClose {
                link(ReportStrings.reviewJob, "briefcase") { m.go(.job, review.job) }
            }
            if repairConflict(change) != nil {
                Confirm(
                    ReportStrings.discard,
                    ReportStrings.confirmDiscard, danger: true,
                    removalContext: label.summary
                ) {
                    m.perform { try workspace.discardReport(change.id, epoch: generation) }
                }.id(change.id).id(label)
            }
            if let snapshot, snapshot.retryID == change.id, change["capture_issue"] == nil {
                action(SyncStrings.retry, primary: false) {
                    m.perform {
                        try workspace.retry(change.id, snapshot)
                        try await m.refresh()
                    }
                }
            }
            if let discard, discard.id == change.id {
                let file = change["blob"] == nil ? "" : SyncStrings.removeFile
                let stop = safetyStop(body) ? SyncStrings.paused : ""
                let detail = [
                    ending?.reason ?? "", file, stop,
                    SyncStrings.keepOthers,
                ].joinedNonEmpty("\n")
                let title =
                    ending == nil ? SyncStrings.discardItem(review.title.lowercased()) : SyncStrings.discardEnd
                Confirm(title, detail, danger: true, removalContext: label.summary) {
                    m.perform {
                        try workspace.discardRefusedEvent(discard)
                        if !workspace.offline && !sendable(workspace.queue).isEmpty { try await m.refresh() }
                    }
                }.id(discard).id(label)
            }
        } else if let ending {
            copy(ending.reason, .ink)
            if !ending.note.trimmed.isEmpty {
                copy(ending.note).textSelection(.enabled)
                CopyButton(ReportStrings.copyEndNote, ending.note)
            }
        } else if closing, let report = workspace.queuedReport(change.id, m.specs) {
            QueuedReportPreview(m: m, report: report).id(report)
        } else {
            if closing {
                copy(ReportStrings.unmatchedBeforeSharing)
            }
            copy(
                [
                    "name", "manufacturer_text", "model_text", "reported_fault", "text", "reason", "choice",
                    "symptom", "root_cause", "action", "notes",
                ]
                .map { contents.str($0) }.joinedNonEmpty("\n")
            ).textSelection(.enabled)
            if let value = contents.obj("quantity")["value"] as? NSNumber {
                copy(value.stringValue + " " + contents.obj("quantity").str("unit"))
            }
        }
    }
}
