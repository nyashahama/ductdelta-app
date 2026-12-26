import SwiftUI

extension Dictionary where Key == String, Value == Any {
    var historyID: String { str("job_id") }
    var site: String { str("site_name").fallback(str("manufacturer_text")).fallback("Unit to identify") }
}

extension FieldScreen {
    func jobSearch() {
        let view = route.page == .day ? "day" : route.page == .history ? "history" : ""
        m.search(
            query(
                "/jobs",
                [
                    ("assigned", field("assigned").fallback("me")), ("q", field("q")), ("include", "details"),
                    ("limit", "50"), ("view", view),
                ]))
    }

    var visibleJobs: [Record] {
        let source = m.results["items"] != nil ? m.results : data
        return listJobs(source.rows("items"), workspace.queue, route.page, field("q"), m.results["items"] != nil)
    }

    private func dayHeader(_ orders: [Record], _ more: Bool) -> some View {
        let labels = workLabels(orders.map { workspace.withJobSite($0) }, m.zone)
        let count = more ? "All jobs" : orders.count == 1 ? "1 job" : "\(orders.count) jobs"
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                kicker(m.format(Date(), "EEEE, d MMMM"))
                Button("History") { m.go(.history) }
                    .font(.custom("Geist-SemiBold", size: 16))
                    .frame(minWidth: 48, minHeight: 48)
            }
            HStack(spacing: 10) {
                heading("Your day", 30)
                if !orders.isEmpty {
                    Menu {
                        ForEach(orders, id: \.id) { job in
                            let title = labels[job.id]?.picker ?? ""
                            Button(title.fallback(job.str("reported_fault")).fallback("Work order")) {
                                m.go(.job, job.id)
                            }
                        }
                        if more {
                            Button("Show more") {
                                if m.results["items"] != nil { m.search("", append: true) } else { m.more() }
                            }
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Text(count).font(.custom("Geist-SemiBold", size: 15))
                            Image(systemName: "chevron.down").font(.footnote.bold())
                        }.padding(.horizontal, 10).frame(minHeight: 48)
                            .foregroundStyle(Color.onSecondary).background(Color.sky, in: Capsule())
                    }.accessibilityLabel("Choose job").accessibilityValue(count)
                }
                Button {
                    m.go(.profile)
                } label: {
                    technicianBadge
                }
                .buttonStyle(.plain).accessibilityLabel("Open profile")
            }
        }
    }

    @ViewBuilder var jobs: some View {
        let today = route.page == .day
        let orders = visibleJobs
        let source = m.results["items"] != nil ? m.results : data
        if today {
            dayHeader(orders, !source.str("next_cursor").isEmpty)
            if !workspace.earlierClear {
                link("Review earlier work", "arrow.triangle.2.circlepath", "Earlier version of DuctDelta") {
                    m.go(.sync)
                }
            }
            if m.lead { link("Lead inbox", "envelope") { m.go(.inbox) } }
        }
        if m.lead {
            options([("me", "My work"), ("anyone", "All jobs")], field("assigned").fallback("me")) {
                if today {
                    m.search($0 == "anyone" ? teamDayPath : dayPath)
                    return
                }
                set("assigned", $0)
                m.results = [:]
                jobSearch()
            }
        }
        if source.flag("saved") && !orders.isEmpty {
            copy(
                route.page == .history ? "Showing completed jobs saved on this phone." : "Showing saved jobs.",
                .cobalt, 15, true)
        }
        if orders.isEmpty && !m.busy {
            heading(
                (workspace.offline || source.flag("saved"))
                    ? "No saved jobs here" : today ? "No visits scheduled" : "No matching jobs")
            copy(
                today
                    ? "Refresh to check for assignments or start a new job."
                    : "Try another search or check your connection.")
            if today {
                action("New job", symbol: "plus") { m.go(.new) }
                if !workspace.offline { action("Refresh schedule", primary: false) { m.resume() } }
            }
        }
        if today {
            let selected = m.dayOrder
            if !selected.id.isEmpty { activeDay(selected) }
            jobGroup("In progress", orders.filter { $0.str("status") == "in_progress" && $0.id != selected.id })
            jobGroup(
                "Open jobs", orders.filter { !["closed", "cancelled", "in_progress"].contains($0.str("status")) })
            jobGroup("Recently finished", orders.filter { ["closed", "cancelled"].contains($0.str("status")) })
        } else if route.page == .history {
            let days = Dictionary(grouping: orders) { m.format($0.str("closed_at"), "yyyy-MM-dd") }
            ForEach(days.keys.sorted(by: >), id: \.self) { date in
                let rows = days[date] ?? []
                let label = m.format(rows.first?.str("closed_at") ?? "", "EEEE, d MMMM yyyy").fallback("Earlier")
                jobGroup(label, rows)
            }
        } else {
            jobGroup("", orders)
        }
        let results = m.results["items"] != nil
        if !(results ? m.results : data).str("next_cursor").isEmpty {
            action("Show more", primary: false) { if results { m.search("", append: true) } else { m.more() } }
        }
    }

    @ViewBuilder func jobGroup(_ label: String, _ jobs: [Record]) -> some View {
        let labels = workLabels(jobs.map { workspace.withJobSite($0) }, m.zone)
        if !jobs.isEmpty && !label.isEmpty { kicker("\(label)   /   \(jobs.count)", .muted) }
        ForEach(jobs, id: \.id) { job in
            let unit = workspace.withJobSite(job).obj("asset")
            panel(.mist) {
                Button {
                    m.go(.job, job.id)
                } label: {
                    VStack(alignment: .leading, spacing: 9) {
                        HStack {
                            kicker(
                                [job.str("external_ref"), jobStatus(job, offline: workspace.offline)]
                                    .joinedNonEmpty(), .cobalt)
                            Image(systemName: "chevron.right").foregroundStyle(Color.ink)
                        }
                        heading(unit.site, 21, .ink)
                        copy(unit.str("site_address"), .muted, 15)
                        copy(String(job.str("reported_fault").prefix(140)), .ink, 17)
                        copy(unit.equipment, .muted, 15)
                        let distinct = labels[job.id]?.detail ?? ""
                        let time = distinct.fallback(m.format(job.str("closed_at").fallback(job.str("opened_at"))))
                        copy([assignedToLabel(job, m.user.id), time].joinedNonEmpty(), .muted, 14)
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityIdentifier("job-" + job.id)
                if let item = workspace.corrections(for: job.id).first {
                    action("Open unsent report") { m.go(.correct, item.id, item.job) }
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
                "A safety concern was reported during an earlier diagnosis. Check the original equipment and consult your lead.",
                danger: true)
        }
        if let log = earlier {
            link("Review safety concern", "exclamationmark.triangle", m.format(log.str("ended_at"))) {
                m.go(.log, log.id, data.id)
            }
        }
    }

    @ViewBuilder private func unitManualLink(_ id: String, _ unit: Record) -> some View {
        if let target = unitManualRoute(id, unit) {
            link("Unit manuals", "book", workspace.manuals.state.summary(unit) ?? "") {
                m.go(.library, target.id, target.context)
            }
        } else {
            copy("No matching manuals for this unit.", .muted, 15)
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
        kicker([data.str("external_ref"), menu.status].joinedNonEmpty())
        heading(unit.site, 29)
        if let site = SiteAddress(unit.str("site_address")) { SiteAddressRow(site: site).id(site.text) }
        panel {
            kicker("Reported issue")
            copy(data.str("reported_fault").fallback("No issue recorded"), .ink, 19, true)
            copy([assignedToLabel(data, m.user.id), m.format(data.str("opened_at"))].joinedNonEmpty(), .muted, 15)
            if !unit.id.isEmpty && data.flag("pending") {
                copy(unit.equipment, .ink, 16, true)
            } else if !unit.id.isEmpty {
                link(unit.equipment, "wrench", "Unit details and history") { m.go(.unit, unit.id) }
            }
        }
        if !menu.refusalID.isEmpty {
            link(menu.reviewLabel, "exclamationmark.circle") { m.go(.sync, menu.refusalID) }
        }
        if let item = workspace.corrections(for: id).first {
            action("Open unsent report") { m.go(.correct, item.id, item.job) }
            if !item.session.isEmpty { link("Visit log", "list.bullet") { m.go(.log, item.session, item.job) } }
        } else if data.flag("pending") {
            if data.flag("can_identify") {
                copy("Saved on this phone. Identify the equipment now or after sync.")
                action("Identify unit") { m.go(.identify, id, "", version) }
            } else if let target = workspace.firstUnitRepairRoute(data) {
                copy("Saved on this phone. The repair will sync after the job and unit.")
                action("Record repair") { m.go(.repair, target.id, target.context, target.version) }
                action("Check sync", primary: false) { m.go(.sync) }
            } else {
                warning(
                    data.flag("refused")
                        ? "Review changes that couldn’t sync." : "Saved on this phone. Sync before continuing.")
                action("Check sync", primary: false) { m.go(.sync) }
            }
        }
        earlierSafety
        if !m.results.flag("blocked"), m.results.obj("pending")["result"] != nil { planSummary(m.results) }
        if mine && !data.flag("pending") {
            if !data.str("asset_id").isEmpty && unit.id.isEmpty {
                warning("Unit details unavailable. Refresh before continuing.")
            } else if unit.id.isEmpty {
                action("Identify unit") { m.go(.identify, id, "", version) }
            } else {
                if active {
                    action(session.str("status") == "concluded" ? "Review diagnosis" : "Continue diagnosis") {
                        m.go(.visit, session.id, id)
                    }
                } else {
                    action("Start diagnosis") { m.go(.start, id, unit.id, version) }
                }
                action("Record repair", primary: false) { m.go(.repair, id, unit.id, version) }
                unitManualLink(data.str("asset_id"), unit)
                if !active && data.strings("fix_record_ids").isEmpty && data.str("fix_record_id").isEmpty {
                    link("Change unit", "pencil") { m.go(.identify, id, "", version) }
                }
            }
        }
        if let target = workspace.planRoute(data, id) {
            let title =
                workspace.drafts[target.draft] != nil
                ? "Continue follow-up draft"
                : m.results.obj("pending").isEmpty ? "Leave a follow-up" : "Review follow-up"
            link(title, "calendar") { m.go(.plan, id, target.context, target.version) }
        }
        historyLinks
        if (!active || !mine) && !session.id.isEmpty {
            link("Diagnosis log", "list.bullet") { m.go(.log, session.id, id) }
        }
        if !mine && !unit.id.isEmpty { unitManualLink(data.str("asset_id"), unit) }
        ForEach(data.rows("ended_diagnoses").filter { $0.id != session.id }, id: \.id) { ended in
            link(
                "Earlier diagnosis", "list.bullet",
                [ended.str("reason").words, m.format(ended.str("ended_at"))].joinedNonEmpty()
            ) {
                m.go(.log, ended.id, id)
            }
        }
    }

    @ViewBuilder var equipment: some View {
        kicker(data.site)
        heading(data.equipment, 27)
        if route.context != "history" {
            if let site = SiteAddress(data.str("site_address")) { SiteAddressRow(site: site).id(site.text) }
            copy([data.str("refrigerant"), data.str("voltage"), data.str("installed_on")].joinedNonEmpty())
            if !data.str("nameplate_photo_key").isEmpty {
                link("View nameplate", "photo") { gallery = .nameplate(route.id) }
            }
            unitManualLink(route.id, data)
        }
        heading("Service history")
        if data.rows("history").isEmpty { copy("No previous visits.") }
        ForEach(data.rows("history"), id: \.historyID) { item in
            panel {
                kicker([m.format(item.str("opened_at")), item.str("status").words].joinedNonEmpty())
                copy(item.str("reported_fault"), .ink, 17, true)
                copy(item.str("root_cause"))
                if item.flag("can_open_job") { link("View job") { m.go(.job, item.str("job_id")) } }
                if !item.str("fix_record_id").isEmpty {
                    link("View report") { m.go(.report, item.str("fix_record_id")) }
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
                requestAction("Start diagnosis", enabled: !m.issueText.trimmed.isEmpty) {
                    if diagnosisAction == .begin { m.startDiagnosis() }
                }
            case .add:
                requestAction("Add new observations to visit") {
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
            warning("The unit or job changed. Review the work order.")
        } else {
            heading(unit.site)
            copy(unit.equipment)
            if !unit.flag("has_manuals") {
                warning(
                    "There’s no matching manual. Suggested checks are unverified. Check the model and use verified references only."
                )
            }
            if comparing && m.results.id != existing.id {
                warning("Review the current visit before continuing.")
                requestAction("Reload visit") { m.perform { try await m.load() } }
            } else {
                if comparing {
                    panel(.sky) {
                        kicker("Diagnosis already started")
                        copy(
                            m.results.rows("events").first { $0.str("kind") == "symptom" }?.obj("payload").str(
                                "text") ?? "", .ink, 17, true)
                        copy("Compare the original issue with your unsent observations below.")
                    }
                }
                startEvidence(comparing)
            }
        }
    }

    @ViewBuilder func startEvidence(_ comparing: Bool) -> some View {
        input(
            "symptom", comparing ? "Your observation" : "Confirm the symptom", data.str("reported_fault"), lines: 3)
        if !data.str("reported_fault").isEmpty {
            action("Use reported issue", primary: false) { set("symptom", data.str("reported_fault")) }
        }

        if !comparing && !reviewingAudio(m.fields) && field("issueAudio").isEmpty {
            Voice(purpose: .symptom) { bytes, _ in m.transcribe(bytes) }
        }
        if reviewingAudio(m.fields) {
            if !field("transcript").isEmpty || m.fields["transcript"] != nil {
                input("transcript", "Review transcription", lines: 3)
                copy(
                    comparing
                        ? "Only approved words can be added to this visit."
                        : "Review the words before you attach the recording. You can keep the text and remove the audio."
                )
                action("Append to symptom", primary: false, enabled: !field("transcript").isEmpty) {
                    m.approveVoice(append: true)
                }
                action("Use transcription", primary: false, enabled: !field("transcript").isEmpty) {
                    m.approveVoice(append: false)
                }
            } else if !comparing {
                copy("Recording saved on this phone. Retry to get a transcript, or discard it and type the issue.")
                requestAction("Retry transcription") { m.transcribe() }
            }
            link("Discard recording and type", danger: true) {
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
                        ? "Only the reviewed text can be added to an existing visit."
                        : "Reviewed audio will be attached to the symptom.", .ink)
                link("Remove audio and keep text", "minus.circle") { m.removeIssueAudio() }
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
                kicker("Photo \(index + 1) of \(photos.count)")
                if let photos = workspace.draftGallery(route, file) {
                    MediaImage(workspace: workspace, id: file, address: "", draft: photos)
                        .id(file).frame(maxWidth: .infinity, minHeight: 196)
                } else {
                    copy("This draft photo is unavailable. Remove it and choose another.")
                }
                if photos.count > 1 {
                    HStack {
                        action("Previous", primary: false, enabled: index > 0) { issueImage = index - 1 }
                        action("Next", primary: false, enabled: index + 1 < photos.count) { issueImage = index + 1 }
                    }
                }
                link("Remove photo \(index + 1)", danger: true) {
                    m.saveIssueFields(removingPhoto(m.fields, slot))
                    issueImage = max(0, index - 1)
                }
            }.id("issue-photos")
        }
        if photos.count < 10 && (!comparing || m.results.str("status") == "active") {
            Photo(m: m, purpose: .issue)
        }
        if comparing {
            Confirm("Continue without adding", "Discard this unsent issue and its photos?", danger: true) {
                m.perform { try await m.finishStart(m.results.id) }
            }
        } else {
            let report = workspace.drafts.obj(m.manualRepair.draft).str("symptom")
            if !photos.isEmpty || !field("issueAudio").isEmpty {
                copy("A repair without diagnosis uses the text only. Your photos and recording stay in this draft.")
            }
            if !report.isEmpty && !field("symptom").isEmpty && report != field("symptom") {
                Confirm(
                    "Close without diagnosis",
                    "Replace the symptom in the saved repair draft? Other report fields will stay as entered."
                ) { m.closeWithoutDiagnosis() }
            } else {
                action("Close without diagnosis", primary: false) { m.closeWithoutDiagnosis() }
            }
        }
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
                if !opened { feedback = "Couldn’t open Maps. Copy the address and paste it into your map app." }
            }
        } label: {
            Label("Open in Maps", systemImage: "map").frame(minHeight: 48)
        }.accessibilityValue(site.text)
        Button {
            feedback = copyLocally(site.text) ? "Address copied" : "Couldn’t copy. Hold the address to select it."
        } label: {
            Label("Copy address", systemImage: "doc.on.doc").frame(minHeight: 48)
        }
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
