import SwiftUI

extension Dictionary where Key == String, Value == Any {
    var historyID: String { str("job_id") }
    var site: String { str("site_name").fallback(str("manufacturer_text")).fallback(JobStrings.needsUnit) }
}

extension FieldScreen {
    func dayTools(inToolbar: Bool) -> some View {
        let now = Date()
        let full = m.format(now, "EEEE, d MMMM")
        let icons = inToolbar && textSize.isAccessibilitySize
        return HStack(spacing: 8) {
            if m.dayCheck != nil {
                if icons {
                    // Use the mark's space for progress. A wrapped status
                    // moves the saved job when the live list arrives.
                    HStack(spacing: 5) {
                        ProgressView().controlSize(.small).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        kicker(CommonStrings.saved)
                    }
                    .padding(.leading, 6)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(DayStrings.checkingSaved)
                } else {
                    kicker(DayStrings.checkingSaved)
                }
            } else {
                ViewThatFits(in: .horizontal) {
                    if !inToolbar { kicker(full).fixedSize() }
                    kicker(m.format(now, "EEE, d MMM")).fixedSize()
                    kicker(m.format(now, "d MMM"))
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .ignore).accessibilityLabel(full)
            }
            Button {
                m.go(.history, "", field("assigned"))
            } label: {
                if icons {
                    toolbarIcon("clock.arrow.circlepath")
                } else {
                    Text(Page.history.title).font(.custom("Geist-SemiBold", size: 16))
                        .fixedSize().fieldTapTarget()
                }
            }.accessibilityLabel(Page.history.title)
        }
    }

    private func dayHeader(_ orders: [Record], _ more: Bool, compactDay: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if !compactDay { dayTools(inToolbar: false) }
            DayHeading(m: m, orders: orders, more: more) {
                Button {
                    m.go(.profile)
                } label: {
                    technicianBadge
                }
                .buttonStyle(.plain).accessibilityLabel(DayStrings.openProfile)
            }
        }
    }

    @ViewBuilder func jobs(compactDay: Bool) -> some View {
        let orders = listJobs(data.rows("items"), workspace.queue, .day, "", false)
        dayHeader(orders, !data.str("next_cursor").isEmpty, compactDay: compactDay)
        if !workspace.earlierClear {
            link(DayStrings.reviewEarlier, "arrow.triangle.2.circlepath", DayStrings.earlierVersion) {
                m.go(.sync)
            }
        }
        if m.lead {
            link(Page.inbox.title, "envelope") { m.go(.inbox) }
            options(
                [("me", SearchStrings.mine), ("anyone", SearchStrings.allJobs)], field("assigned").fallback("me")
            ) {
                m.search($0 == "anyone" ? teamDayPath : dayPath)
            }
        }
        if m.dayCheck == nil && data.flag("saved") && !orders.isEmpty {
            copy(DayStrings.showingSaved, .cobalt, 15, true)
        }
        if orders.isEmpty && !m.busy {
            heading((workspace.offline || data.flag("saved")) ? DayStrings.noSaved : DayStrings.empty)
            copy(workspace.offline ? DayStrings.emptyOffline : DayStrings.tryAgain)
            action(Page.new.title, symbol: "plus") { m.go(.new) }
            if !workspace.offline { action(DayStrings.refresh, primary: false) { m.resume() } }
        }
        let selected = m.dayOrder
        let labels = workLabels(orders.map { workspace.withJobSite($0) }, m.zone)
        if !selected.id.isEmpty { activeDay(selected, labels[selected.id]) }
        jobGroup(
            DayStrings.inProgress, orders.filter { $0.str("status") == "in_progress" && $0.id != selected.id },
            labels)
        jobGroup(
            DayStrings.openJobs,
            orders.filter { !["closed", "cancelled", "in_progress"].contains($0.str("status")) }, labels)
        jobGroup(DayStrings.recent, orders.filter { ["closed", "cancelled"].contains($0.str("status")) }, labels)
        if !data.str("next_cursor").isEmpty {
            action(CommonStrings.showMore, primary: false) { m.more() }
        }
    }

    @ViewBuilder private func jobGroup(_ label: String, _ jobs: [Record], _ labels: [String: WorkLabel])
        -> some View
    {
        if !jobs.isEmpty && !label.isEmpty { kicker(DayStrings.group(label, jobs.count), .muted) }
        if !jobs.isEmpty {
            VStack(spacing: 0) {
                ForEach(jobs, id: \.id) { job in
                    if job.id != jobs.first?.id { Divider().accessibilityHidden(true) }
                    let row = workspace.withJobSite(job)
                    let unit = visitUnit(row.obj("asset"))
                    let label = labels[job.id]
                    let context = dayContext(row, label)
                    let mine = job.str("assigned_to") == m.user.id
                    let assignment = mine && field("assigned") != "anyone" ? "" : assignedToLabel(job, m.user.id)
                    let extra = [assignment, m.format(job.str("closed_at"))].joinedNonEmpty()
                    Button {
                        m.go(.job, job.id)
                    } label: {
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 4) {
                                kicker(
                                    [job.str("external_ref"), jobStatus(job, offline: workspace.offline)]
                                        .joinedNonEmpty(), .onSecondary)
                                heading(unit.title, 20)
                                let issue = singleLine(job.str("reported_fault"))
                                if !issue.isEmpty {
                                    Text(issue).font(.custom("Geist-Regular", size: 16))
                                        .foregroundStyle(Color.ink).lineLimit(2)
                                }
                                if !context.isEmpty {
                                    copy(context, .muted, 15)
                                        .accessibilityLabel(dayContext(row, label, spoken: true))
                                }
                                if !extra.isEmpty { copy(extra, .muted, 15) }
                            }
                            Image(systemName: "chevron.right")
                                .foregroundStyle(Color.muted)
                                .accessibilityHidden(true)
                        }.padding(.vertical, 14).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityIdentifier("job-" + job.id)
                    if let item = workspace.corrections(for: job.id).first {
                        action(ReportStrings.openUnsent, primary: false) { m.go(.correct, item.id, item.job) }
                            .padding(.bottom, 12)
                    }
                }
            }
        }
    }

    @ViewBuilder var workOrder: some View {
        switch route.page {
        case .new: newJobForm
        case .job: jobDetail
        case .unit: equipment
        case .identify: identify
        case .start: startCheck
        default: EmptyView()
        }
    }

    @ViewBuilder var earlierSafety: some View {
        let earlier = safetyLog(data)
        if earlier != nil || data.flag("_safety_reported") {
            warning(
                JobStrings.safetyConcern,
                danger: true)
        }
        if let log = earlier {
            link(JobStrings.reviewConcern, "exclamationmark.triangle", m.format(log.str("ended_at"))) {
                m.go(.log, log.id, data.id)
            }
        }
    }

    @ViewBuilder private func unitManualLink(_ id: String, _ unit: Record) -> some View {
        if let target = unitManualRoute(id, unit) {
            link(JobStrings.manuals, "book", workspace.manuals.state.summary(unit) ?? "") {
                m.go(.library, target.id, target.context)
            }
        } else {
            copy(JobStrings.noManual, .muted, 15)
            manualHelp
        }
    }

    @ViewBuilder var jobDetail: some View {
        let unit = workspace.withJobSite(data).obj("asset")
        let session = data.obj("session")
        let version = data.int("version")
        let id = route.id
        let active = ["active", "concluded"].contains(session.str("status"))
        let mine = assignedWork(data, m.user.id)
        let menu = workspace.jobActions(data)
        WorkOrderReference(text: [data.str("external_ref"), menu.status].joinedNonEmpty())
        heading(unit.site, 29)
        if let site = SiteAddress(unit.str("site_address")) { SiteAddressRow(site: site).id(site.text) }
        panel {
            kicker(JobStrings.issue)
            copy(data.str("reported_fault").fallback(JobStrings.noIssue), .ink, 19, true)
            copy([assignedToLabel(data, m.user.id), m.format(data.str("opened_at"))].joinedNonEmpty(), .muted, 15)
            if !unit.id.isEmpty && data.flag("pending") {
                copy(unit.equipment, .ink, 16, true)
            } else if !unit.id.isEmpty {
                link(unit.equipment, "wrench", JobStrings.history) { m.go(.unit, unit.id) }
            }
        }
        if !menu.refusalID.isEmpty {
            link(menu.reviewLabel, "exclamationmark.circle") { m.go(.sync, menu.refusalID) }
        }
        if let row = workspace.queue.first(where: {
            $0.str("resource_id") == id && workspace.repairComparison($0) != nil
        }) {
            link(JobStrings.reviewUnsent, "doc.text") { m.go(.sync, row.id) }
        }
        if let item = workspace.corrections(for: id).first {
            action(ReportStrings.openUnsent) { m.go(.correct, item.id, item.job) }
            if !item.session.isEmpty { link(Page.log.title, "list.bullet") { m.go(.log, item.session, item.job) } }
        } else if data.flag("pending") {
            if data.flag("can_identify") {
                copy(JobStrings.identifyOffline)
                action(Page.identify.title) { m.go(.identify, id, "", version) }
            } else if let target = workspace.firstUnitRepairRoute(data) {
                copy(JobStrings.repairOffline)
                action(workspace.drafts[target.draft] == nil ? JobStrings.recordRepair : JobStrings.resumeRepair) {
                    m.go(.repair, target.id, target.context, target.version)
                }
                action(AccountStrings.checkSync, primary: false) { m.go(.sync) }
            } else if let match = workspace.unitReplacement(id) {
                copy(JobStrings.duplicate)
                action(JobStrings.reviewMatch) { m.go(.sync, match.creation.id) }
            } else {
                warning(
                    data.flag("refused")
                        ? JobStrings.reviewSync : JobStrings.syncFirst)
                action(AccountStrings.checkSync, primary: false) { m.go(.sync) }
            }
        }
        earlierSafety
        if !m.results.flag("blocked"), m.results.obj("pending")["result"] != nil { planSummary(m.results) }
        if mine && !data.flag("pending") {
            let repairs = workspace.repairLinks(data)
            if !data.str("asset_id").isEmpty && unit.id.isEmpty {
                warning(JobStrings.refreshUnit)
            } else if !unit.id.isEmpty {
                if active {
                    action(
                        session.str("status") == "concluded"
                            ? JobStrings.reviewDiagnosis : JobStrings.continueDiagnosis
                    ) {
                        m.go(.visit, session.id, id)
                    }
                } else {
                    action(Page.start.title) { m.go(.start, id, unit.id, version) }
                }
                action(repairs.title, primary: false) { m.go(.repair, id, unit.id, version) }
                unitManualLink(data.str("asset_id"), unit)
                if !active && data.strings("fix_record_ids").isEmpty && data.str("fix_record_id").isEmpty {
                    link(ReadingStrings.changeUnit, "pencil") { m.go(.identify, id, "", version) }
                }
            }
            ForEach(repairs.earlier, id: \.self) { source in
                link(
                    unit.id.isEmpty ? JobStrings.viewDraft : JobStrings.earlierRepair, "doc.text",
                    source.context == unit.id ? JobStrings.reviewSaved : JobStrings.checkUnit
                ) {
                    m.go(.repair, source.id, source.context, source.version)
                }
            }
            if unit.id.isEmpty && data.str("asset_id").isEmpty {
                action(Page.identify.title) { m.go(.identify, id, "", version) }
            }
        }
        if let target = workspace.planRoute(data, id) {
            let title =
                workspace.drafts[target.draft] != nil
                ? JobStrings.followUpDraft
                : m.results.obj("pending").isEmpty ? JobStrings.leaveFollowUp : JobStrings.reviewFollowUp
            link(title, "calendar") { m.go(.plan, id, target.context, target.version) }
        }
        historyLinks
        if !active || !mine, session.str("status") != "abandoned", session.str("job_id") == id,
            validEditID(session.id)
        {
            link(JobStrings.log, "list.bullet") { m.go(.log, session.id, id) }
        }
        if !mine && !unit.id.isEmpty { unitManualLink(data.str("asset_id"), unit) }
        visitLinks(visitIndex(id, data.rows("ended_diagnoses"), session, m.zone))
    }

    @ViewBuilder var equipment: some View {
        kicker(data.site)
        heading(data.equipment, 27)
        if route.context != "history" {
            if let site = SiteAddress(data.str("site_address")) { SiteAddressRow(site: site).id(site.text) }
            copy([data.str("refrigerant"), data.str("voltage"), data.str("installed_on")].joinedNonEmpty())
            if !data.str("nameplate_photo_key").isEmpty {
                link(JobStrings.nameplate, "photo") { gallery = .nameplate(route.id) }
            }
            unitManualLink(route.id, data)
        }
        heading(JobStrings.serviceHistory)
        if data.rows("history").isEmpty { copy(JobStrings.noVisits) }
        ForEach(data.rows("history"), id: \.historyID) { item in
            panel {
                kicker([m.format(item.str("opened_at")), item.str("status").words].joinedNonEmpty())
                copy(item.str("reported_fault"), .ink, 17, true)
                copy(item.str("root_cause"))
                if item.flag("can_open_job") { link(ReportStrings.viewJob) { m.go(.job, item.str("job_id")) } }
                if !item.str("fix_record_id").isEmpty {
                    link(JobStrings.viewReport) { m.go(.report, item.str("fix_record_id")) }
                }
            }
        }
    }

    func requestAction(
        _ title: String, primary: Bool = true, symbol: String? = nil,
        enabled: Bool = true, _ send: @escaping () -> Void
    ) -> some View {
        let control = RetryAction(title, wait: m.actionWait, enabled: enabled && !m.busy)
        return action(control.label, primary: primary, symbol: symbol, enabled: control.enabled) {
            if m.actionWait == 0 && !m.busy { send() }
        }
    }

    var diagnosisAction: StartAction {
        startAction(route, data, m.results, m.user.id, workspace.queue, m.fields)
    }

    @ViewBuilder var startFooter: some View {
        Divider()
        HStack(spacing: 8) {
            switch diagnosisAction {
            case .begin:
                requestAction(Page.start.title, enabled: !m.issueText.trimmed.isEmpty) {
                    if diagnosisAction == .begin { m.startDiagnosis() }
                }
            case .add:
                requestAction(IssueStrings.addObservations) {
                    if diagnosisAction == .add { m.addToCurrent() }
                }
            case .hidden: EmptyView()
            }
            formKeyboardButton
        }.padding(.horizontal, 12).padding(.vertical, 6)
    }

    @ViewBuilder var startCheck: some View {
        earlierSafety
        let unit = data.obj("asset")
        let existing = data.obj("session")
        let comparing = ["active", "concluded"].contains(existing.str("status"))
        if route.context != unit.id || !["open", "in_progress"].contains(data.str("status")) {
            warning(IssueStrings.changed)
        } else {
            heading(unit.site)
            copy(unit.equipment)
            if !unit.flag("has_manuals") {
                warning(
                    IssueStrings.unverified
                )
            }
            if comparing && m.results.id != existing.id {
                warning(IssueStrings.checkVisit)
                requestAction(IssueStrings.reload) { m.perform { try await m.load() } }
            } else {
                if comparing {
                    panel(.sky) {
                        kicker(IssueStrings.started)
                        copy(
                            m.results.rows("events").first { $0.str("kind") == "symptom" }?.obj("payload").str(
                                "text") ?? "", .ink, 17, true)
                        copy(IssueStrings.compare)
                    }
                }
                startEvidence(comparing)
            }
        }
    }

    @ViewBuilder func startEvidence(_ comparing: Bool) -> some View {
        let entry = m.issueEntry
        input(
            "symptom", comparing ? IssueStrings.observation : IssueStrings.confirm, IssueStrings.describe,
            lines: 3, initialValue: entry.reported)
        if entry.needsConfirmation {
            Confirm(IssueStrings.useReported, entry.prompt, primary: false) { set("symptom", entry.reported) }
        } else if entry.canRestore {
            action(IssueStrings.useReported, primary: false) { set("symptom", entry.reported) }
        }

        if !comparing && !reviewingAudio(m.fields) && field("issueAudio").isEmpty {
            Voice(purpose: .symptom) { bytes, _ in m.transcribe(bytes) }
        }
        if reviewingAudio(m.fields) {
            if m.fields["transcript"] != nil && !field("pendingAudio").trimmed.isEmpty {
                let review = m.transcriptReview
                input("transcript", IssueStrings.reviewTranscript, lines: 3, inlineWarning: review.warning)
                copy(
                    comparing
                        ? IssueStrings.approvedOnly
                        : IssueStrings.reviewAudio
                )
                if review.offersAppend {
                    action(IssueStrings.append, primary: false, enabled: review.canAppend) {
                        m.approveVoice(append: true)
                    }
                }
                if let prompt = review.replacePrompt {
                    Confirm(IssueStrings.replace, prompt, primary: false) {
                        m.approveVoice(append: false, confirmed: true)
                    }
                } else {
                    action(
                        review.offersAppend ? IssueStrings.replace : IssueStrings.useTranscript, primary: false,
                        enabled: review.canUse
                    ) {
                        m.approveVoice(append: false)
                    }
                }
            } else if !comparing {
                copy(IssueStrings.saved)
                requestAction(IssueStrings.retry) { m.transcribe() }
            }
            link(IssueStrings.discard, danger: true) {
                m.removeIssueAudio()
                Task { @MainActor in
                    await Task.yield()
                    if route.page == .start && !reviewingAudio(m.fields) { focus = "symptom" }
                }
            }
        } else {
            if !field("issueAudio").isEmpty {
                copy(
                    comparing
                        ? IssueStrings.textOnly
                        : IssueStrings.attachAudio, .ink)
                link(IssueStrings.removeAudio, "minus.circle") { m.removeIssueAudio() }
            }
            startAttachments(comparing)
        }
    }

    @ViewBuilder func startAttachments(_ comparing: Bool) -> some View {
        let photos = issuePhotos(m.fields)
        if !photos.isEmpty {
            let index = min(issueImage, photos.count - 1)
            let slot = photos[index]
            let file = field("_" + slot)
            panel {
                kicker(IssueStrings.photo(index + 1, photos.count))
                if let photos = workspace.draftGallery(route, file) {
                    MediaImage(workspace: workspace, id: file, address: "", draft: photos)
                        .id(file).frame(maxWidth: .infinity, minHeight: 196)
                } else {
                    copy(IssueStrings.missingPhoto)
                }
                if photos.count > 1 {
                    HStack {
                        action(CommonStrings.previous, primary: false, enabled: index > 0) {
                            issueImage = index - 1
                        }
                        action(CommonStrings.next, primary: false, enabled: index + 1 < photos.count) {
                            issueImage = index + 1
                        }
                    }
                }
                link(IssueStrings.removePhoto(index + 1), danger: true) {
                    m.saveIssueFields(removingPhoto(m.fields, slot))
                    issueImage = max(0, index - 1)
                }
            }.id("issue-photos")
        }
        if photos.count < 10 && (!comparing || m.results.str("status") == "active") {
            Photo(m: m, purpose: .issue)
        }
        if comparing {
            Confirm(IssueStrings.continueWithoutAdding, IssueStrings.discardQuestion, danger: true) {
                m.perform { try await m.finishStart(m.results.id) }
            }
        } else {
            let report = workspace.drafts.obj(m.manualRepair.draft).str("symptom")
            if !photos.isEmpty || !field("issueAudio").isEmpty {
                copy(IssueStrings.repairTextOnly)
            }
            if !report.isEmpty && !field("symptom").isEmpty && report != field("symptom") {
                Confirm(
                    IssueStrings.closeWithoutDiagnosis,
                    IssueStrings.replaceSymptom,
                    primary: false
                ) { m.closeWithoutDiagnosis() }
            } else {
                action(IssueStrings.closeWithoutDiagnosis, primary: false) { m.closeWithoutDiagnosis() }
            }
        }
    }
}

// The identifier and status belong together, even when they wrap.
// Use the font's own spacing and expose the whole padded row to VoiceOver.
private struct WorkOrderReference: View {
    let text: String

    var body: some View {
        let value = text.uppercased()
        Text(verbatim: value)
            .font(.custom("GeistMono-Medium", size: 13, relativeTo: .footnote))
            .foregroundStyle(Color.onSecondary)
            .lineSpacing(2)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, 3)
            .frame(maxWidth: .infinity, minHeight: 24, alignment: .leading)
            .accessibilityElement(children: .combine)
            .contentShape(.accessibility, Rectangle())
            .accessibilityLabel(Text(verbatim: value))
            .accessibilityIdentifier("work-order-reference")
    }
}

private struct SiteAddressRow: View {
    let site: SiteAddress
    @Environment(\.openURL) private var openURL
    @State private var feedback = ""

    @ViewBuilder private var controls: some View {
        Button {
            feedback = ""
            openURL(site.maps) { opened in
                if !opened { feedback = JobStrings.mapsUnavailable }
            }
        } label: {
            Label(JobStrings.directions, systemImage: "map")
                .fixedSize(horizontal: false, vertical: true)
                .fieldTapTarget()
        }.accessibilityLabel(JobStrings.directions).accessibilityValue(site.text)
        Button {
            feedback = copyLocally(site.text) ? JobStrings.addressCopied : JobStrings.selectAddress
        } label: {
            Label(JobStrings.copyAddress, systemImage: "doc.on.doc")
                .fixedSize(horizontal: false, vertical: true)
                .fieldTapTarget()
        }.accessibilityLabel(JobStrings.copyAddress)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            copy(site.text).textSelection(.enabled)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 20) { controls }.fixedSize(horizontal: true, vertical: false)
                VStack(alignment: .leading, spacing: 0) { controls }
            }
            .font(.custom("Geist-SemiBold", size: 15, relativeTo: .body))
            .foregroundStyle(Color.onSecondary)
            .buttonStyle(.plain)
            if !feedback.isEmpty { copy(feedback, .ink, 15, true) }
        }
    }
}

private struct DayHeading<Profile: View>: View {
    let m: FieldModel
    let orders: [Record]
    let more: Bool
    @ViewBuilder let profile: () -> Profile
    @State private var picking = false

    private var picker: some View {
        let count = more ? SearchStrings.allJobs : DayStrings.jobs(orders.count)
        return Button {
            picking = true
        } label: {
            HStack(spacing: 4) {
                Text(count).font(.custom("Geist-SemiBold", size: 15))
                Image(systemName: "chevron.down").font(.footnote.bold())
            }.padding(.horizontal, 10).frame(minHeight: 48)
                .foregroundStyle(Color.onSecondary).background(Color.sky, in: Capsule())
        }.accessibilityLabel(DayStrings.chooseJob).accessibilityValue(count)
    }

    // Measure the complete row. A partially wrapped job count can push the
    // active site behind Continue visit. Keep the sheet on the stable parent.
    private var header: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 10) {
                heading(DayStrings.title, 30).fixedSize()
                    .frame(maxWidth: .infinity, alignment: .leading)
                if !orders.isEmpty { picker.fixedSize() }
                profile()
            }
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 10) {
                    heading(DayStrings.title)
                    profile()
                }
                if !orders.isEmpty { picker }
            }
        }
    }

    var body: some View {
        header
            .sheet(isPresented: $picking) {
                let labels = workLabels(orders.map { m.workspace.withJobSite($0) }, m.zone)
                VStack(spacing: 8) {
                    HStack {
                        heading(DayStrings.chooseJob)
                        Button {
                            picking = false
                        } label: {
                            toolbarIcon("xmark")
                        }.accessibilityLabel(DayStrings.closeList)
                    }.padding(.horizontal, 20).padding(.top, 16)
                    ScrollView {
                        LazyVStack(spacing: 8) {
                            ForEach(orders, id: \.id) { job in
                                let title = labels[job.id]?.picker ?? ""
                                link(title.fallback(job.str("reported_fault")).fallback(Page.job.title)) {
                                    picking = false
                                    m.go(.job, job.id)
                                }
                                Divider()
                            }
                            if more {
                                action(CommonStrings.showMore, primary: false, enabled: !m.busy) { m.more() }
                            }
                        }.padding(.horizontal, 20).padding(.bottom, 20)
                    }
                }.presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
            }
            .onChange(of: m.workspace.epoch) { _, _ in picking = false }
    }
}
