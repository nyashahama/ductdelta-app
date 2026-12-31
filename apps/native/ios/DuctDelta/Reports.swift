import SwiftUI
import UIKit

extension FieldScreen {
    @ViewBuilder var reportUnitLabel: some View {
        let closing = route.page == .repair
        let asset = closing ? data.obj("asset") : m.reportEquipment
        if !asset.id.isEmpty && asset.id == data.str("asset_id") {
            let unit = visitUnit(asset)
            VStack(alignment: .leading, spacing: 4) {
                let address = [closing ? data.str("external_ref") : "", asset.str("site_name")].joinedNonEmpty()
                if !address.isEmpty { kicker(address) }
                if !unit.equipment.isEmpty { copy(unit.equipment, .ink, 19, true) }
                if !unit.serial.isEmpty {
                    copy(UnitStrings.shortSerial(unit.serial), .ink, 16).accessibilityLabel(
                        UnitStrings.serialLabel(unit.serial))
                }
            }.textSelection(.enabled)
        } else if !closing {
            copy(ReportStrings.missingUnit, .muted, 15)
        }
    }

    @ViewBuilder private func earlierDraft(_ review: EarlierRepair) -> some View {
        heading(JobStrings.earlierRepair, 26)
        if review.sameUnit { reportUnitLabel }
        copy(review.message)
        if !review.text.isEmpty {
            panel(.mist) {
                copy(review.text, .ink).textSelection(.enabled)
            }
        }
        if review.canMove {
            Confirm(
                ReportStrings.useDraft,
                ReportStrings.moveQuestion
            ) {
                m.perform {
                    let next = try workspace.adoptEarlierRepair(review)
                    try await m.open(next, replace: true)
                }
            }.id(review)
        } else if review.currentDraft {
            action(ReportStrings.openDraft) {
                m.perform { try await m.open(review.target, replace: true) }
            }
        }
        action(ReportStrings.viewJob, primary: false) { m.go(.job, review.source.id) }
        if review.source == review.target {
            link(ReportStrings.manageDrafts, "doc.text") { m.go(.drafts) }
        }
    }

    private func reportSection(_ number: String, _ title: String) -> some View {
        HStack(spacing: 10) {
            Text(number).font(.custom("GeistMono-Medium", size: 14, relativeTo: .body))
                .foregroundStyle(Color.onSecondary).accessibilityHidden(true)
            heading(title, 20)
        }.padding(.top, 10)
    }

    @ViewBuilder var repair: some View {
        let edit = route.page == .edit
        if route.page == .repair && !m.repairReady {
            if data.id == route.id, let review = workspace.earlierRepair(route) {
                earlierDraft(review)
            } else if m.busy {
                copy(ReportStrings.checkingHistory)
            } else {
                action(ReportStrings.checkVisitAgain) { m.perform { try await m.load() } }
            }
        } else if route.page == .report {
            report
        } else if edit && !m.editProblem.isEmpty {
            reviewEdits
        } else if data.int("version") != route.version || route.context != data.str("asset_id")
            || route.context.isEmpty
        {
            warning(ReportStrings.recordChanged)
            copy([field("root_cause"), field("action"), field("notes")].joinedNonEmpty())
        } else {
            if !edit { earlierSafety }
            reportUnitLabel
            if !edit {
                let status = m.repairPrompt.status
                if !status.isEmpty { copy(status, m.draftWriteFailed ? .danger : .muted, 15) }
                let issue = reportSymptom(data, m.results, m.fields)
                if !issue.reference.isEmpty {
                    kicker(issue.label)
                    VisitSymptom(text: issue.reference, inLog: false).id(issue.reference)
                }
                if issue.editable { input("symptom", ReportStrings.symptom, issue.hint, lines: 2) }
                if m.stopped {
                    warning(ReportStrings.safetyConcern, danger: true)
                    copy(VisitDelivery(m.results, workspace.queue).safety, .ink, 16, true)
                }
                if !field("_original").isEmpty {
                    warning(ReportStrings.staleEvidence)
                }
                if m.results.flag("missing") {
                    warning(ReportStrings.missingEvidence)
                }
                if field("result") != "unverified" { repairPlan }
                if let accepted = acceptedCause(m.results), !m.stopped, !missingStep(m.results),
                    field("root_cause") != accepted || field("accepted") != "yes"
                {
                    Confirm(
                        ReportStrings.useCause, ReportStrings.replaceCause
                    ) {
                        set("root_cause", accepted)
                        set("proposal", accepted)
                        set("accepted", "yes")
                    }
                }
            }
            reportSection("01", ReportStrings.repairWork)
            input("root_cause", ReportStrings.cause, ReportStrings.causeHint, lines: 2)
            input(
                "action", ReportStrings.workEntry, ReportStrings.workHint, lines: 3,
                shortLabel: PlanStrings.customerUpdate)
            copy(
                ReportStrings.workWarning, .muted,
                15)
            reportSection("02", ReportStrings.service)
            if let evidence = m.evidence {
                readingCheck(evidence)
            } else if !field("after").isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    warning(
                        ReportStrings.missingCheck,
                        danger: true)
                    action(ReadingStrings.remove, primary: false) { set("after", "") }
                }.id("after")
            }
            if !field("_previousVerification").isEmpty {
                copy(ReportStrings.previous, .ink, 16, true)
                copy(field("_previousVerification")).textSelection(.enabled)
                copy(ReportStrings.verifyAgain)
            }
            VStack(alignment: .leading, spacing: 8) {
                options(serviceResults, field("result")) { set("result", $0) }
                if let issue = m.reportWarnings.first(where: { $0.field == "result" }) {
                    warning(issue.message, danger: true)
                }
            }.id("result")
            if field("result") == "restored" {
                input("restored", ReportStrings.verify, ReportStrings.test, lines: 2)
            }
            if field("result") == "unverified" {
                input("unverified", ReportStrings.reason, lines: 2)
                if !edit {
                    warning(ReportStrings.followUpEnds)
                    repairPlan
                }
            }
            reportSection("03", ReportStrings.details)
            repairSection(.codes) { faultCodes }
            supplies
            input("notes", ReportStrings.privateNotes, lines: 3)
            copy(ReportStrings.privateHint, .muted, 15)
            if !edit && m.repairPrompt.canKeepOpen {
                action(ReportStrings.keepJobOpen, primary: false) { m.back() }
            }
        }
    }

    @ViewBuilder func reportFooter(brief: Bool) -> some View {
        let shown = route
        let choice = reportAction(
            route, data, ready: m.repairReady, issue: m.editProblem, changed: m.editChanged, wait: m.actionWait)
        if choice != .hidden {
            let label = choice == .close ? m.repairPrompt.label : ReportStrings.saveEdits
            let confirmation =
                choice == .close
                ? m.repairPrompt.confirmation : ReportStrings.checkBeforeSending
            let showCancel = focus == nil && (choice == .save || choice == .waiting)
            // Preserve the open confirmation as the keyboard dismisses.
            let controls =
                showCancel && textSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
            Divider()
            controls {
                if showCancel {
                    action(CommonStrings.cancel, primary: false) { m.back() }.controlSize(.large)
                }
                if choice == .done && focus == nil {
                    action(CommonStrings.done) { m.leaveEditor() }
                } else if choice == .waiting {
                    action(ReportStrings.saveIn(m.actionWait), enabled: false) {}
                } else if choice == .done {
                    action(label, enabled: false) {}
                } else {
                    let reviewedFields = m.fields
                    Confirm(
                        label, repairReview(reviewedFields, confirmation),
                        shortLabel: brief
                            ? (choice == .close ? m.repairPrompt.shortLabel : ReportStrings.save) : nil,
                        validate: {
                            guard route == shown else { return false }
                            return m.validatedReport(edit: shown.page == .edit).warnings.isEmpty
                        }
                    ) {
                        guard m.route == shown, m.fields == reviewedFields,
                            choice != .close
                                || (label == m.repairPrompt.label && confirmation == m.repairPrompt.confirmation)
                        else { return }
                        m.perform { try await m.closeOut() }
                    }.id([label, confirmation])
                }
                formKeyboardButton
            }.padding(.horizontal, 12).padding(.vertical, 6)
        }
    }

    @ViewBuilder private var repairPlan: some View {
        if !data.flag("pending") && assignedWork(data, m.user.id) {
            link(ReportStrings.followUp, "calendar") { m.go(.plan, route.id, route.context, route.version) }
        }
    }

    @ViewBuilder private var reviewEdits: some View {
        let changed = !m.competingEdit.id.isEmpty || data.int("version") != route.version
        heading(changed ? ReportStrings.changedTitle : ReportStrings.reviewEdits)
        warning(m.editProblem)
        if !m.fields.isEmpty {
            let unsaved = editSummary(m.fields, m.evidence)
            copy(unsaved, .ink).textSelection(.enabled)
            CopyButton(ReportStrings.copyEdits, unsaved)
        }
        if !m.competingEdit.id.isEmpty {
            panel(.mist) { copy(savedReportSummary(m.competingEdit, m.evidence), .ink).textSelection(.enabled) }
        }
        action(ReportStrings.viewLatest) { m.perform { try await m.open(m.reportDestination, replace: true) } }
        if !m.fields.isEmpty {
            action(DraftStrings.discardEdits, primary: false, danger: true) { m.showDiscard = true }
        }
    }

    private func repairSection<Content: View>(
        _ section: RepairSection, suggested: Bool = false, @ViewBuilder content: () -> Content
    ) -> some View {
        let open = m.repairSections.open(section, m.fields)
        return VStack(alignment: .leading, spacing: 12) {
            link(
                section.title, nil,
                open ? "" : section.summary(m.fields, m.reportWarnings, suggested: suggested), expanded: open
            ) {
                focus = nil
                m.repairSections = m.repairSections.toggle(section, m.fields)
                m.focusRequest = open ? "" : section.anchor
            }
            if open { content() }
        }.id(section.anchor)
    }

    private func addCodes() {
        guard !field("pendingCode").isEmpty else { return }
        m.repairSections = m.repairSections.showing(.codes)
        for (name, value) in ReportCodes(m.fields).add() { set(name, value) }
        m.focusRequest = "pendingCode"
    }

    @ViewBuilder var faultCodes: some View {
        let codes = ReportCodes(m.fields)
        ForEach(Array(codes.codes.enumerated()), id: \.offset) { index, code in
            panel {
                copy(code, .ink, 17, true)
                link(ReportStrings.removeCode(index + 1), "minus.circle", danger: true) {
                    for (name, value) in ReportCodes(m.fields).remove(index) { set(name, value) }
                }
            }
        }
        input(
            "pendingCode", codes.entryLabel, ReportStrings.separatorHint, inlineWarning: codes.warning,
            done: addCodes
        )
        if !field("pendingCode").isEmpty {
            action(ReportStrings.addCode, primary: false, symbol: "plus", enabled: codes.canAdd, addCodes)
        }
    }

    func addPart(_ suggestion: Record? = nil) {
        let changes = SupplyRows(m.fields).addPart(suggestion)
        guard let count = changes["parts"].flatMap(Int.init) else { return }
        for (key, value) in changes { set(key, value) }
        m.focusRequest = (suggestion == nil ? "part" : "qty") + String(count - 1)
    }

    @ViewBuilder var supplies: some View {
        let rows = SupplyRows(m.fields)
        let suggestions =
            route.page == .repair && !m.stopped && !missingStep(m.results) && rows.canAddPart
            ? acceptedProposal(m.results)?.obj("conclusion").rows("parts") ?? [] : []
        repairSection(.parts, suggested: !suggestions.isEmpty) {
            if let issue = m.reportWarnings.first(where: { $0.field == "parts" }) {
                warning(issue.message, danger: true).id("parts")
            }
            ForEach(Array(rows.parts.enumerated()), id: \.element) { offset, i in
                let suffix = rows.parts.count > 1 ? " \(offset+1)" : ""
                panel {
                    input("part\(i)", ReportStrings.number + suffix, next: "desc\(i)")
                    input("desc\(i)", ReportStrings.description + suffix, NewJobStrings.optional, next: "qty\(i)")
                    input("qty\(i)", ReportStrings.quantityTitle + suffix)
                    link(ReportStrings.removePart + suffix, danger: true) {
                        focus = nil
                        set("removePart\(i)", "yes")
                    }
                }
            }
            if rows.canAddPart {
                if !suggestions.isEmpty {
                    panel(.sky) {
                        kicker(ReportStrings.suggestedParts)
                        copy(ReportStrings.usedParts)
                        ForEach(Array(suggestions.enumerated()), id: \.offset) { _, item in
                            link(
                                ReportStrings.addItem(
                                    [item.str("part_number"), item.str("description")].joinedNonEmpty()), "plus"
                            ) {
                                addPart(item)
                            }
                        }
                    }
                }
                action(ReportStrings.addPart, primary: false, symbol: "plus") { addPart() }
            }
        }
        repairSection(.gas) {
            if let issue = m.reportWarnings.first(where: { $0.field == "gas" }) {
                warning(issue.message, danger: true).id("gas")
            }
            ForEach(Array(rows.gas.enumerated()), id: \.element) { offset, i in
                let suffix = rows.gas.count > 1 ? " \(offset+1)" : ""
                panel {
                    input("type\(i)", UnitStrings.refrigerant + suffix, ReportStrings.example, next: "charged\(i)")
                    input("charged\(i)", ReportStrings.chargedLabel + suffix, next: "recovered\(i)")
                    input("recovered\(i)", ReportStrings.recoveredLabel + suffix)
                    link(ReportStrings.removeGas + suffix, danger: true) {
                        focus = nil
                        set("removeGas\(i)", "yes")
                    }
                }
            }
            if rows.canAddGas {
                action(ReportStrings.addGas, primary: false, symbol: "plus") {
                    let type = data.obj("asset").str("refrigerant")
                    let changes = SupplyRows(m.fields).addGas(type)
                    guard let count = changes["gas"].flatMap(Int.init) else { return }
                    for (key, value) in changes { set(key, value) }
                    m.focusRequest = (type.isEmpty ? "type" : "charged") + String(count - 1)
                }
            }
        }
    }

    @ViewBuilder var report: some View {
        let evidence = m.evidence
        let check = serviceCheck(data.str("notes"), evidence)
        let earlier = data.bool("current_for_job") == false
        if m.reportDelivered { SyncReceipt() }
        kicker(
            [
                earlier ? ReportStrings.earlierVisit : ReportStrings.confirmed, m.reportLinks?.source?.label ?? "",
                m.format(data.str("confirmed_at")),
            ].joinedNonEmpty())
        heading(data.str("root_cause"), 27)
        reportUnitLabel
        copy(data.str("symptom"))
        if let evidence { RepairChart(source: evidence, after: check.after) }
        panel {
            kicker(ReportStrings.work)
            copy(data.str("action"), .ink, 18, true)
            if let label = serviceResults.first(where: { $0.0 == confirmedResult(data, evidence) })?.1 {
                copy(label, .cobalt, 16, true)
            }
            if !check.verification.isEmpty { copy(ReportStrings.verified(check.verification), .ink) }
            if !check.notes.isEmpty { copy(check.notes) }
            if !data.strings("fault_codes").isEmpty { copy(data.strings("fault_codes").joined(separator: ", ")) }
            ForEach(Array(data.rows("parts_used").enumerated()), id: \.offset) { _, part in
                copy(reportPart(part))
            }
            ForEach(Array(data.rows("refrigerant").enumerated()), id: \.offset) { _, gas in
                copy(reportGas(gas))
            }
        }
        let review = ReviewDecision(data)
        VStack(alignment: .leading, spacing: 6) {
            kicker(ReportStrings.outcome)
            copy(review.label, .ink, 17, true)
            if let date = review.reviewedAt { copy(ReportStrings.reviewed(m.format(date, "d MMM yyyy"))) }
            if let note = review.teamNote {
                kicker(ReportStrings.note)
                copy(note, .ink).textSelection(.enabled)
            }
        }
        if workspace.editLinkIssue(data, route) == nil {
            link(Page.edit.title, "pencil") { m.go(.edit, route.id, data.str("asset_id"), data.int("version")) }
        }
        reportActions
        if !data.str("session_id").isEmpty {
            if m.results.id == data.str("session_id") && m.results.str("job_id") == data.str("job_id") {
                link(Page.log.title, "list.bullet") { m.go(.log, data.str("session_id"), data.str("job_id")) }
            } else if workspace.offline {
                copy(ReportStrings.reconnectLog)
            } else {
                copy(ReportStrings.missingLog)
                action(ReportStrings.checkLog, primary: false) { m.perform { try await m.prepareReport() } }
            }
        }
        historyLinks
    }

    @ViewBuilder func visitLinks(_ index: VisitIndex) -> some View {
        if let latest = index.latest {
            link(ReportStrings.openLog, "list.bullet", latest.detail) { m.go(.log, latest.id, latest.job) }
        }
        if index.earlier.count == 1, let earlier = index.earlier.first {
            link(ReportStrings.earlierLog, "list.bullet", earlier.detail) { m.go(.log, earlier.id, earlier.job) }
        } else if index.earlier.count > 1 {
            DisclosureGroup(ReportStrings.earlierLogs(index.earlier.count)) {
                ForEach(index.earlier) { item in
                    link(item.detail, "list.bullet") { m.go(.log, item.id, item.job) }
                }
            }.id(index.earlier).padding(.vertical, 8)
        }
    }

    @ViewBuilder var historyLinks: some View {
        if let links = m.reportLinks {
            if route.page == .job, let current = links.current {
                link(Page.report.title, "checkmark.circle", current.label) {
                    m.go(.report, current.id, current.job)
                }
            }
            if links.earlier.count == 1, let earlier = links.earlier.first {
                link(ReportStrings.earlierReport, "clock.arrow.circlepath", earlier.label) {
                    m.go(.report, earlier.id, earlier.job)
                }
            } else if links.earlier.count > 1 {
                DisclosureGroup(ReportStrings.earlierReports(links.earlier.count)) {
                    ForEach(links.earlier, id: \.id) { earlier in
                        link(earlier.label, "doc.text") { m.go(.report, earlier.id, earlier.job) }
                    }
                }.id(route).padding(.vertical, 8)
            }
            if route.page == .report {
                visitLinks(visitIndex(data.str("job_id"), links.logs, [:], m.zone))
            }
            if links.needsConnection { copy(ReportStrings.reconnectHistory) }
        }
    }
}

private struct SyncReceipt: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var appeared = false

    var body: some View {
        HStack(spacing: 9) {
            Image(systemName: "checkmark.circle.fill")
                .font(.title2).foregroundStyle(Color.onSecondary)
                .scaleEffect(appeared || reduceMotion ? 1 : 0.75)
                .accessibilityHidden(true)
            copy(ReportStrings.delivered, .onSecondary, 17, true)
        }.padding(14).background(Color.sky, in: RoundedRectangle(cornerRadius: 16))
            .onAppear {
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) { appeared = true }
                UIAccessibility.post(notification: .announcement, argument: ReportStrings.delivered)
            }
    }
}
