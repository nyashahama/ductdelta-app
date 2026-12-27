import SwiftUI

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
                    copy("S/N " + unit.serial, .ink, 16).accessibilityLabel("Serial number " + unit.serial)
                }
            }.textSelection(.enabled)
        } else if !closing {
            copy("Original unit details unavailable.", .muted, 15)
        }
    }

    @ViewBuilder private func earlierDraft(_ review: EarlierRepair) -> some View {
        heading("Earlier repair draft", 26)
        if review.sameUnit { reportUnitLabel }
        copy(review.message)
        if !review.text.isEmpty {
            panel(.mist) {
                copy(review.text, .ink).textSelection(.enabled)
            }
        }
        if review.canMove {
            Confirm(
                "Use earlier draft",
                "Move this work to the current diagnosis? Choose the service result again before saving. Nothing will be sent."
            ) {
                m.perform {
                    let next = try workspace.adoptEarlierRepair(review)
                    try await m.open(next, replace: true)
                }
            }.id(review)
        } else if review.currentDraft {
            action("Open current draft") {
                m.perform { try await m.open(review.target, replace: true) }
            }
        }
        action("View job", primary: false) { m.go(.job, review.source.id) }
        if review.source == review.target {
            link("Manage saved drafts", "doc.text") { m.go(.drafts) }
        }
    }

    @ViewBuilder var repair: some View {
        let edit = route.page == .edit
        if route.page == .repair && !m.repairReady {
            if data.id == route.id, let review = workspace.earlierRepair(route) {
                earlierDraft(review)
            } else if m.busy {
                copy("Checking visit history…")
            } else {
                action("Check visit again") { m.perform { try await m.load() } }
            }
        } else if route.page == .report {
            report
        } else if edit && !m.editProblem.isEmpty {
            reviewEdits
        } else if data.int("version") != route.version || route.context != data.str("asset_id")
            || route.context.isEmpty
        {
            warning("The record changed. Review the new version before saving.")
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
                if issue.editable { input("symptom", "Symptom", issue.hint, lines: 2) }
                if m.stopped {
                    warning(
                        "Safety concern reported. Do not perform the disputed check. Record only your own findings.",
                        danger: true)
                }
                if !field("_original").isEmpty {
                    warning("The evidence changed. Review your own work and choose the service result again.")
                }
                if m.results.flag("missing") {
                    warning("Visit evidence is unavailable. Only your own findings can be used.")
                }
                if field("result") != "unverified" { repairPlan }
                if let accepted = acceptedCause(m.results), !m.stopped, !missingStep(m.results),
                    field("root_cause") != accepted || field("accepted") != "yes"
                {
                    Confirm(
                        "Use accepted cause", "Replace the current cause with the one you accepted in this visit?"
                    ) {
                        set("root_cause", accepted)
                        set("proposal", accepted)
                        set("accepted", "yes")
                    }
                }
            }
            input("root_cause", "Confirmed cause", "What did you find?", lines: 2)
            input("action", "Work performed", "What did you do?", lines: 3)
            copy(
                "This can appear in the customer update. Put technical details in private service notes.", .muted,
                15)
            if let evidence = m.evidence {
                readingCheck(evidence)
            } else if !field("after").isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    warning(
                        "The follow-up reading has no matching check. Remove it or review the original unit.",
                        danger: true)
                    action("Remove reading", primary: false) { set("after", "") }
                }.id("after")
            }
            heading("Service at visit", 21)
            if !field("_previousVerification").isEmpty {
                copy("Previous check for reference", .ink, 16, true)
                copy(field("_previousVerification")).textSelection(.enabled)
                copy("Confirm the service result again before saving.")
            }
            VStack(alignment: .leading, spacing: 8) {
                options(serviceResults, field("result")) { set("result", $0) }
                if let issue = m.reportWarnings.first(where: { $0.field == "result" }) {
                    warning(issue.message, danger: true)
                }
            }.id("result")
            if field("result") == "restored" {
                input("restored", "How did you verify service?", "Test performed and result", lines: 2)
            }
            if field("result") == "unverified" {
                input("unverified", "Why couldn’t you verify service?", lines: 2)
                if !edit {
                    warning("Closing this job ends any active follow-up. Keep it open if another visit is needed.")
                    repairPlan
                }
            }
            repairSection(.codes) { faultCodes }
            supplies
            input("notes", "Private service notes", lines: 3)
            copy("Visible to your team. Excluded from the customer update.", .muted, 15)
            if !edit && m.repairPrompt.canKeepOpen {
                action("Keep job open", primary: false) { m.back() }
            }
        }
    }

    @ViewBuilder func reportFooter(brief: Bool) -> some View {
        let shown = route
        let choice = reportAction(
            route, data, ready: m.repairReady, issue: m.editProblem, changed: m.editChanged, wait: m.actionWait)
        if choice != .hidden {
            let label = choice == .close ? m.repairPrompt.label : "Save edits"
            let confirmation =
                choice == .close
                ? m.repairPrompt.confirmation : "Check the equipment, work and service result before submitting."
            Divider()
            HStack(spacing: 8) {
                if focus == nil && (choice == .save || choice == .waiting) {
                    action("Cancel", primary: false) { m.back() }
                }
                if choice == .done && focus == nil {
                    action("Done") { m.leaveEditor() }
                } else if choice == .waiting {
                    action("Save in " + String(m.actionWait) + "s", enabled: false) {}
                } else if choice == .done {
                    action(label, enabled: false) {}
                } else {
                    Confirm(
                        label, confirmation,
                        shortLabel: brief ? (choice == .close ? m.repairPrompt.shortLabel : "Save") : nil,
                        validate: {
                            guard route == shown else { return false }
                            return m.validatedReport(edit: shown.page == .edit).warnings.isEmpty
                        }
                    ) {
                        guard m.route == shown, choice != .close || label == m.repairPrompt.label else { return }
                        m.perform { try await m.closeOut() }
                    }.id(label)
                }
                formKeyboardButton
            }.padding(.horizontal, 12).padding(.vertical, 6)
        }
    }

    @ViewBuilder private var repairPlan: some View {
        if !data.flag("pending") && assignedWork(data, m.user.id) {
            link("Plan a follow-up", "calendar") { m.go(.plan, route.id, route.context, route.version) }
        }
    }

    @ViewBuilder private var reviewEdits: some View {
        let changed = !m.competingEdit.id.isEmpty || data.int("version") != route.version
        heading(changed ? "Report changed" : "Review your edits")
        warning(m.editProblem)
        if !m.fields.isEmpty {
            let unsaved = editSummary(m.fields, m.evidence)
            copy(unsaved, .ink).textSelection(.enabled)
            CopyButton("Copy edits", unsaved)
        }
        if !m.competingEdit.id.isEmpty {
            panel(.mist) { copy(savedReportSummary(m.competingEdit, m.evidence), .ink).textSelection(.enabled) }
        }
        action("View latest report") { m.perform { try await m.open(m.reportDestination, replace: true) } }
        if !m.fields.isEmpty {
            action("Discard edits", primary: false, danger: true) { m.showDiscard = true }
        }
    }

    private func repairSection<Content: View>(
        _ section: RepairSection, suggested: Bool = false, @ViewBuilder content: () -> Content
    ) -> some View {
        let open = m.repairSections.open(section, m.fields)
        return VStack(alignment: .leading, spacing: 12) {
            link(
                section.rawValue, nil,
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
                link("Remove code \(index+1)", "minus.circle", danger: true) {
                    for (name, value) in ReportCodes(m.fields).remove(index) { set(name, value) }
                }
            }
        }
        input(
            "pendingCode", codes.entryLabel, "Separate codes with commas", inlineWarning: codes.warning,
            done: addCodes
        )
        if !field("pendingCode").isEmpty {
            action("Add code", primary: false, symbol: "plus", enabled: codes.canAdd, addCodes)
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
                    input("part\(i)", "Part number" + suffix, next: "desc\(i)")
                    input("desc\(i)", "Description" + suffix, "Optional", next: "qty\(i)")
                    input("qty\(i)", "Quantity" + suffix)
                    link("Remove part" + suffix, danger: true) {
                        focus = nil
                        set("removePart\(i)", "yes")
                    }
                }
            }
            if rows.canAddPart {
                if !suggestions.isEmpty {
                    panel(.sky) {
                        kicker("Suggested parts")
                        copy("Add only parts you used and enter the quantity.")
                        ForEach(Array(suggestions.enumerated()), id: \.offset) { _, item in
                            link(
                                "Add " + [item.str("part_number"), item.str("description")].joinedNonEmpty(), "plus"
                            ) {
                                addPart(item)
                            }
                        }
                    }
                }
                action("Add part", primary: false, symbol: "plus") { addPart() }
            }
        }
        repairSection(.gas) {
            if let issue = m.reportWarnings.first(where: { $0.field == "gas" }) {
                warning(issue.message, danger: true).id("gas")
            }
            ForEach(Array(rows.gas.enumerated()), id: \.element) { offset, i in
                let suffix = rows.gas.count > 1 ? " \(offset+1)" : ""
                panel {
                    input("type\(i)", "Refrigerant" + suffix, "R-410A", next: "charged\(i)")
                    input("charged\(i)", "Charged (lb)" + suffix, next: "recovered\(i)")
                    input("recovered\(i)", "Recovered (lb)" + suffix)
                    link("Remove refrigerant" + suffix, danger: true) {
                        focus = nil
                        set("removeGas\(i)", "yes")
                    }
                }
            }
            if rows.canAddGas {
                action("Add refrigerant", primary: false, symbol: "plus") {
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
        kicker(
            [
                earlier ? "Earlier visit" : "Confirmed", m.reportLinks?.source?.label ?? "",
                m.format(data.str("confirmed_at")),
            ].joinedNonEmpty())
        heading(data.str("root_cause"), 27)
        reportUnitLabel
        copy(data.str("symptom"))
        if let evidence { RepairChart(source: evidence, after: check.after) }
        panel {
            kicker("Work performed")
            copy(data.str("action"), .ink, 18, true)
            if let label = serviceResults.first(where: { $0.0 == confirmedResult(data, evidence) })?.1 {
                copy(label, .cobalt, 16, true)
            }
            if !check.verification.isEmpty { copy("Verification: " + check.verification, .ink) }
            if !check.notes.isEmpty { copy(check.notes) }
            if !data.strings("fault_codes").isEmpty { copy(data.strings("fault_codes").joined(separator: ", ")) }
            ForEach(Array(data.rows("parts_used").enumerated()), id: \.offset) { _, part in
                let quantity = (part["quantity"] as? NSNumber)?.stringValue ?? ""
                copy([part.str("part_number"), part.str("description"), "× " + quantity].joinedNonEmpty())
            }
            ForEach(Array(data.rows("refrigerant").enumerated()), id: \.offset) { _, gas in
                let charged = (gas["charged_lb"] as? NSNumber)?.stringValue ?? ""
                let recovered = (gas["recovered_lb"] as? NSNumber)?.stringValue ?? ""
                copy("\(gas.str("refrigerant")) · recovered \(recovered) lb · charged \(charged) lb")
            }
        }
        let review = ReviewDecision(data)
        VStack(alignment: .leading, spacing: 6) {
            kicker("Review outcome")
            copy(review.label, .ink, 17, true)
            if let date = review.reviewedAt { copy("Reviewed · " + m.format(date, "d MMM yyyy")) }
            if let note = review.teamNote {
                kicker("Note for technicians")
                copy(note, .ink).textSelection(.enabled)
            }
        }
        if workspace.editLinkIssue(data, route) == nil {
            link("Edit report", "pencil") { m.go(.edit, route.id, data.str("asset_id"), data.int("version")) }
        }
        reportActions
        if !data.str("session_id").isEmpty {
            if m.results.id == data.str("session_id") && m.results.str("job_id") == data.str("job_id") {
                link("Visit log", "list.bullet") { m.go(.log, data.str("session_id"), data.str("job_id")) }
            } else if workspace.offline {
                copy("Reconnect to check the visit log.")
            } else {
                copy("The visit log is unavailable.")
                action("Check visit log", primary: false) { m.perform { try await m.prepareReport() } }
            }
        }
        historyLinks
    }

    @ViewBuilder func visitLinks(_ index: VisitIndex) -> some View {
        if let latest = index.latest {
            link("View visit log", "list.bullet", latest.detail) { m.go(.log, latest.id, latest.job) }
        }
        if index.earlier.count == 1, let earlier = index.earlier.first {
            link("Earlier visit log", "list.bullet", earlier.detail) { m.go(.log, earlier.id, earlier.job) }
        } else if index.earlier.count > 1 {
            DisclosureGroup("Earlier visit logs (\(index.earlier.count))") {
                ForEach(index.earlier) { item in
                    link(item.detail, "list.bullet") { m.go(.log, item.id, item.job) }
                }
            }.id(index.earlier).padding(.vertical, 8)
        }
    }

    @ViewBuilder var historyLinks: some View {
        if let links = m.reportLinks {
            if route.page == .job, let current = links.current {
                link("Service report", "checkmark.circle", current.label) { m.go(.report, current.id, current.job) }
            }
            if links.earlier.count == 1, let earlier = links.earlier.first {
                link("Earlier report", "clock.arrow.circlepath", earlier.label) {
                    m.go(.report, earlier.id, earlier.job)
                }
            } else if links.earlier.count > 1 {
                DisclosureGroup("Earlier reports (\(links.earlier.count))") {
                    ForEach(links.earlier, id: \.id) { earlier in
                        link(earlier.label, "doc.text") { m.go(.report, earlier.id, earlier.job) }
                    }
                }.id(route).padding(.vertical, 8)
            }
            if route.page == .report {
                visitLinks(visitIndex(data.str("job_id"), links.logs, [:], m.zone))
            }
            if links.needsConnection { copy("Reconnect to open other reports and visit logs.") }
        }
    }
}
