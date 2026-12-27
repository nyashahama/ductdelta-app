import SwiftUI

private struct FontLicense: View {
    @State private var reading = false
    private static let license = Bundle.main.url(forResource: "LICENSE", withExtension: "txt")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }

    var body: some View {
        link(reading ? "Hide font license" : "Geist font license", "doc.text") { reading.toggle() }
        if reading {
            copy(Self.license ?? "Geist uses the SIL Open Font License, Version 1.1.", .ink, 15)
                .textSelection(.enabled)
        }
    }
}

extension CheckCorrection {
    fileprivate var assignmentLabel: String {
        [site, serial.isEmpty ? "" : "S/N " + serial].joinedNonEmpty()
            .fallback(session.isEmpty ? "Job report" : "Diagnosis report")
    }
}

private struct QueuedReportPreview: View {
    let m: FieldModel
    let report: QueuedReport
    @State private var result = ""

    var body: some View {
        copy("Saved on this phone. The server hasn’t confirmed this repair yet.")
        copy(report.office, .ink).textSelection(.enabled)
        action("Copy office notes", primary: false, symbol: "doc.on.doc", enabled: !m.busy) {
            guard m.route.page == .sync, !m.locked, !m.busy,
                let text = m.workspace.queuedOffice(report, m.specs)
            else {
                result = "The report changed. Review Sync before copying."
                return
            }
            result = copyLocally(text) ? "Office notes copied" : "Select the notes above to copy them."
        }
        if !result.isEmpty { copy(result, .cobalt, 16, true) }
    }
}

extension FieldScreen {
    @ViewBuilder private var signedInDevices: some View {
        if let review = m.devices.review {
            let button = RetryAction("Sign it out", wait: m.devices.wait, enabled: !workspace.offline)
            heading("Sign this device out?", 26)
            panel {
                copy(review.target.name, .ink, 18, true)
                copy(m.deviceDetail(review.target))
            }
            copy("They’ll need a new code to sign in. You’ll stay signed in here.")
            if workspace.offline { warning("Reconnect to sign this device out.") }
            action(button.label, danger: true, enabled: button.enabled) { m.signOutDevice(review) }
            action("Keep signed in", primary: false) { m.back() }
        } else if let rows = deviceRows(data), let mine = rows.first {
            panel {
                kicker("This device")
                copy(mine.name, .ink, 18, true)
                copy(m.deviceDetail(mine))
            }
            if rows.count > 1 {
                heading("Other devices", 22)
                copy("Select a device to review and sign it out.")
                ForEach(rows.dropFirst()) { device in
                    link(device.name, nil, m.deviceDetail(device)) { m.selectDevice(device.id) }
                }
            } else {
                copy("You’re only signed in on this phone.")
            }
        } else {
            warning("Couldn’t verify the device list.")
            action("Try again") { m.perform { try await m.load() } }
        }
    }

    @ViewBuilder var profile: some View {
        let pending = workspace.counts.summary
        switch route.page {
        case .profile:
            heading("Profile", 30)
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
            link("Saved drafts", "pencil") { m.go(.drafts) }
            link("Job history", "calendar") { m.go(.history) }
            if m.lead { link("Lead inbox", "envelope") { m.go(.inbox) } }
            link("Saved manuals", "book") { m.go(.library) }
            link("Signed-in devices", "lock") { m.go(.devices) }
            link("App details", "info.circle") { m.go(.account) }
            link("Sign out", "rectangle.portrait.and.arrow.right", danger: true) { m.go(.signOut) }
        case .account:
            heading("DuctDelta")
            copy(
                "iOS · " + (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
            )
            if let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String {
                copy("Build " + build)
            }
            copy([m.company.str("name"), m.zone.identifier, m.company.str("unit_system").words].joinedNonEmpty())
            copy(workspace.origin)
            DataUse()
            FontLicense()
        case .signOut:
            heading("Sign out of DuctDelta?")
            copy(pending)
            previousWork
            if let risk = workspace.counts.signOutWarning {
                warning(risk)
                if !workspace.queue.isEmpty {
                    action("Check sync") { m.perform { try await m.open(Route(.sync), replace: true) } }
                }
                if !workspace.drafts.isEmpty {
                    action("Saved drafts", primary: workspace.queue.isEmpty) {
                        m.perform { try await m.open(Route(.drafts), replace: true) }
                    }
                }
            }
            Confirm(
                "Sign out", "Remove this account’s saved data and unsent changes from this phone?", danger: true,
                m.logout)
        case .devices:
            signedInDevices
        case .drafts:
            let choices = workspace.draftChoices(m.zone)
            previousWork
            if workspace.drafts.isEmpty && workspace.earlierClear { copy("No unfinished drafts on this phone.") }
            ForEach(orderedDraftKeys(workspace.drafts), id: \.self) { key in
                if key.hasPrefix("earlier:") {
                    let note = EarlierNote(workspace.drafts.obj(key))
                    panel {
                        kicker("Earlier draft")
                        DisclosureGroup(note.title) {
                            copy(note.text, .ink).textSelection(.enabled)
                            if note.canCopy { CopyButton("Copy draft", note.text) }
                            if let snapshot = workspace.recovery(key) {
                                Confirm(
                                    "Resume draft",
                                    "Check your current assignment and copy these entries to a new draft? The earlier copy stays here. Nothing is sent."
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
                earlier ? "Discard earlier draft" : "Discard draft", "Remove this draft from this phone?",
                danger: true, removalContext: context
            ) {
                m.perform { try workspace.discardDraft(review) }
            }.id(review).id(context)
        }
    }

    @ViewBuilder var unsentReports: some View {
        ForEach(workspace.corrections(), id: \.id) { item in
            link("Open unsent report", "doc.text", item.assignmentLabel) { m.go(.correct, item.id, item.job) }
        }
    }

    @ViewBuilder private var correctServiceCheck: some View {
        if let item = m.correction, item.id == route.id, item.job == route.context {
            heading("Correct service check")
            panel {
                kicker("Original report")
                copy(item.assignmentLabel, .ink, 18, true)
                copy(item.text, .ink).textSelection(.enabled)
                CopyButton("Copy report", item.text)
                if !item.session.isEmpty { link("Visit log", "list.bullet") { m.go(.log, item.session, item.job) } }
            }
            let result = field("result")
            let check = singleLine(field(result))
            let tooLong = check.unicodeScalars.count > 500
            let valid = !tooLong && !check.utf8.contains(0) && verificationAllowed(result, check)
            let save = workspace.offline ? "Save report offline" : "Close & save report"
            heading("Service at visit", 21)
            copy("Choose the result again. Enter a new test or reason, even if the report includes a reading.")
            options(serviceResults, result) { set("result", $0) }
            if result == "restored" {
                input("restored", "How did you verify service?", "Test performed and result", lines: 2)
            }
            if result == "unverified" { input("unverified", "Why couldn’t you verify service?", lines: 2) }
            if tooLong {
                warning("Shorten the check to 500 characters or fewer.")
            } else if !check.isEmpty && !valid {
                warning(
                    result == "restored"
                        ? "Describe the successful test or choose Unable to verify."
                        : "Explain why service could not be checked.")
            }
            if valid {
                Confirm(
                    save,
                    "Replace the service check and close the job when this report syncs? Your work, readings, parts and team notes stay the same."
                ) {
                    m.perform { try await m.saveCorrection() }
                }
            } else {
                action(save, enabled: false) {}
            }
        } else {
            warning("This report is no longer available to correct. Review the saved changes in Sync.")
            link("Check sync", "arrow.triangle.2.circlepath") { m.go(.sync) }
        }
        action("Cancel", primary: false) { m.back() }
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
                    kicker(workspace.offline ? "Sync · Offline" : "Sync")
                    Image(systemName: "chevron.right").foregroundStyle(Color.ink)
                }
                HStack(alignment: .top, spacing: 9) {
                    syncNumber("Waiting", counts.waiting)
                    syncNumber("Needs attention", counts.attention, danger: counts.attention > 0)
                    syncNumber("Drafts", counts.drafts)
                }
            }
        }.buttonStyle(.plain).accessibilityLabel(workspace.offline ? "Sync status, offline" : "Sync status")
            .accessibilityValue(counts.summary)
    }

    @ViewBuilder var previousWork: some View {
        if workspace.unscopedEarlier {
            warning(
                "Earlier work has no confirmed server. Keep this app installed. Ask your lead to help recover it before changing phones."
            )
        }
        if !workspace.moveProblem.isEmpty { warning(workspace.moveProblem) }
        if !workspace.earlierClear && workspace.previous == nil {
            if workspace.moveProblem.isEmpty && !workspace.unscopedEarlier {
                copy("Reconnect to check for earlier work.")
            }
            action("Check earlier work", primary: false) { m.perform { try await workspace.retryEarlier() } }
        }
        if let previous = workspace.previous {
            panel {
                kicker("Earlier version")
                heading("Unsent work on this phone", 21)
                let changes = previous.changes.count == 1 ? "1 change" : "\(previous.changes.count) changes"
                let drafts = previous.notes.count == 1 ? "1 draft" : "\(previous.notes.count) drafts"
                let captures = previous.files.count == 1 ? "1 attachment" : "\(previous.files.count) attachments"
                copy([changes, drafts, captures].joinedNonEmpty())
                copy("You can review older notes in Saved drafts. Any newer drafts stay unchanged.")
                Confirm(
                    "Move and sync",
                    "Move this account’s work into DuctDelta, remove the earlier copies and send waiting changes when connected?"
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
                    ? (failed == 1 ? "1 needs attention" : "\(failed) need attention")
                    : workspace.waitingOnSpeech
                        ? "Saved recordings"
                        : workspace.queue.isEmpty ? "All changes sent" : "\(workspace.queue.count) waiting")
        }
        if !workspace.drafts.isEmpty {
            link("Saved drafts", "pencil", String(workspace.drafts.count)) { m.go(.drafts) }
        }
        copy(
            workspace.offline
                ? "Offline · Changes are saved on this phone." : "Connected to " + m.company.str("name"))
        if !workspace.lastSync.isEmpty { copy("Last sent " + m.format(workspace.lastSync), .muted, 15) }
        if m.retrySeconds > 0 { warning("The server asked us to wait. Retrying in \(m.retrySeconds) s.") }
        if workspace.counts.waiting > 0 {
            action("Sync now", symbol: "arrow.clockwise", enabled: m.retrySeconds == 0) {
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
        let pending = change.flag("awaiting_confirmation") ? "Awaiting confirmation" : "Waiting to send"
        kicker(failed ? "Needs attention" : pending, failed ? .danger : .cobalt)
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
                "Dismiss cancellation", "Remove this refused cancellation? The job and all other changes stay.",
                danger: true
            ) {
                m.perform { try workspace.dismissCancellation(change.id, resource) }
            }
        }
        if change["existing_unit"] == nil && (change.str("blob") == "photo" || change["capture_issue"] != nil) {
            SavedUpload(m: m, row: change, snapshot: snapshot).id(snapshot).id(change.id)
        }
        if change["speech_after"] != nil { copy("Saved. Waiting for a transcript. You can type instead.") }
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
                    kicker("Confirmed report")
                    copy(m.format(comparison.confirmed, "d MMM yyyy · HH:mm:ss"), .ink, 15)
                    copy(comparison.cause, .ink, 17, true)
                    copy(comparison.action, .ink)
                }
                kicker("Your unsent report")
            } else if refusedClose {
                warning(
                    "This repair wasn’t sent. Check the work order in Day before starting another report.",
                    danger: true)
            } else if change["capture_issue"] == nil {
                warning(change.str("error"), danger: true)
            }
            if let item {
                action("Correct service check", symbol: "pencil") { m.go(.correct, item.id, item.job) }
            } else if refused {
                copy("We couldn’t confirm this report matches a saved assignment. Check the latest visit.")
            }
            if review.text != review.title {
                copy(review.text, .ink).textSelection(.enabled)
                if let ending, !ending.note.trimmed.isEmpty {
                    CopyButton("Copy end note", ending.note)
                } else {
                    CopyButton(refusedClose ? "Copy unsent report" : "Copy details", review.text)
                }
            }
            if !refused && review.canRecover && change["existing_unit"] == nil {
                Confirm(
                    "Move to draft",
                    "Move this rejected work into an editable draft? Any linked unit selection moves with it. Nothing is sent."
                ) {
                    m.perform {
                        let target = try await workspace.recoverChange(change, generation: generation)
                        try await m.open(target, replace: true)
                    }
                }
            }
            if !review.report.isEmpty { link("Review latest report", "doc.text") { m.go(.report, review.report) } }
            if let comparison {
                link("View job", "briefcase") { m.go(.job, comparison.job) }
            } else if !review.job.isEmpty && !refusedClose {
                link("Review latest job", "briefcase") { m.go(.job, review.job) }
            }
            if repairConflict(change) != nil {
                Confirm(
                    "Discard unsent report",
                    "Remove only this unsent report? The confirmed repair and any newer work stay.", danger: true,
                    removalContext: label.summary
                ) {
                    m.perform { try workspace.discardReport(change.id, epoch: generation) }
                }.id(change.id).id(label)
            }
            if let snapshot, snapshot.retryID == change.id, change["capture_issue"] == nil {
                action("Retry this change", primary: false) {
                    m.perform {
                        try workspace.retry(change.id, snapshot)
                        try await m.refresh()
                    }
                }
            }
            if let discard, discard.id == change.id {
                let file = change["blob"] == nil ? "" : "This also removes its file from this phone."
                let stop = safetyStop(body) ? "Guidance stays paused for safety." : ""
                let detail = [
                    ending?.reason ?? "", file, stop,
                    "Your other changes and drafts stay saved. This cannot be undone.",
                ].joinedNonEmpty("\n")
                let title = ending == nil ? "Discard this " + review.title.lowercased() : "Discard end request"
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
                CopyButton("Copy end note", ending.note)
            }
        } else if closing, let report = workspace.queuedReport(change.id, m.specs) {
            QueuedReportPreview(m: m, report: report).id(report)
        } else {
            if closing {
                copy("We couldn’t match this report to a saved assignment. Check the latest visit before sharing.")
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
