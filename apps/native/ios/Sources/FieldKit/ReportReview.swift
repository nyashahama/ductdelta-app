import Foundation

/// Preserve the unsent version until explicit discard or a new close-out. A
/// flagged proposal can no longer populate a fresh report or its parts list.
func reviewRepair(_ form: [String: String], _ fingerprint: String, _ stopped: Bool) -> [String: String] {
    guard !form.isEmpty else { return form }
    let fromProposal = guidedRepair(form)
    // Ending a visit need not increment the parent job's version. Never
    // turn guidance from that visit into a manual repair for its successor.
    let visit = fingerprint.prefix { $0 != "\n" }
    let source = (form["_evidence"] ?? "").prefix { $0 != "\n" }
    let retired = fromProposal && (stopped || visit.isEmpty || source != visit)
    guard retired || form["_evidence"] != fingerprint else { return form }
    var next = retired ? form.filter { ["symptom", "notes", "_fixCount"].contains($0.key) } : form
    if fromProposal && !retired { next["_fromProposal"] = "yes" }
    for key in ["after", "previousAfter", "confirmAfter", "result", "accepted", "proposal"] {
        next.removeValue(forKey: key)
    }
    next["_evidence"] = fingerprint
    let original = (try? JSONSerialization.data(withJSONObject: form, options: .sortedKeys))?.base64EncodedString()
    next["_original"] = form["_original"] ?? original
    return next
}

func guidedRepair(_ draft: Record) -> Bool {
    !draft.str("proposal").isEmpty || draft.str("accepted") == "yes" || draft.str("_fromProposal") == "yes"
}

func reportEditContext(_ report: Record) -> String {
    ["job_id", "session_id", "confirmed_by"].map { report.str($0) }.joined(separator: "|")
}

extension FieldModel {
    var stopped: Bool { results.rows("events").contains(where: safetyStop) }
    var evidence: RepairEvidence? { repairReading(results, specs) }
    var evidenceKey: String {
        [results.id, stopped ? "held" : "clear", acceptedIdentity(results), evidence?.identity ?? ""].joined(
            separator: "\n")
    }

    func prepareReport(acceptedVisit: Record? = nil) async throws {
        let closing = route.page == .repair
        if closing {
            repairReady = false
            if earlierReport(fields, record) {
                fields = [:]
                results = [:]
                return
            }
        }
        if !closing {
            let shown = route
            let original = record
            reportEquipment = [:]
            let unit = try await workspace.reportUnit(original)
            guard shown == route, record.id == original.id, workspace.signedIn, !workspace.updateRequired else {
                throw CancellationError()
            }
            if unit.id == record.str("asset_id") { reportEquipment = unit }
        }
        let job = closing ? route.id : record.str("job_id")
        let summary = record.obj("session")
        let active = ["active", "concluded"].contains(summary.str("status"))
        let id = closing ? (active ? summary.id : "") : record.str("session_id")
        results = [:]
        guard id.isEmpty || validReportSession(id) else {
            throw ServiceError(ReportStrings.wrongVisit)
        }
        if let acceptedVisit, closing, acceptedVisit.id == id, acceptedVisit.str("job_id") == job {
            results = acceptedVisit
        } else if !id.isEmpty {
            do {
                let visit = try await workspace.get("/sessions/" + id)
                guard visit.id == id, visit.str("job_id") == job else {
                    throw ServiceError(ReportStrings.wrongVisit)
                }
                results =
                    closing
                    ? workspace.displayVisit(keepingSteps(visit, summary))
                    : workspace.displayVisit(visit, readOnly: true)
                if closing && missingStep(results) { results["missing"] = true }
            } catch {
                if !workspace.signedIn || workspace.updateRequired { throw error }
                if closing {
                    // Keep manual reporting available, with no inherited recommendation.
                    results = workspace.displayVisit(["id": id, "job_id": job, "missing": true])
                }
            }
        }
        if closing, fields.isEmpty, let cause = acceptedCause(results), !missingStep(results) {
            fields = ["_evidence": evidenceKey, "root_cause": cause, "proposal": cause, "accepted": "yes"]
        } else if closing, !fields.isEmpty {
            let reviewed = reviewRepair(fields, evidenceKey, stopped || results.flag("missing"))
            if reviewed != fields {
                fields = reviewed
                try workspace.saveDraft(route.draft, fields: reviewed)
            }
        }
        if closing { repairReady = true }
        if !closing { editDeadline = workspace.editAccess(record, route).deadline }
        if route.page == .edit && record.int("version") == route.version && record.str("asset_id") == route.context
        {
            let saved = fields
            prefill(record)
            originalEdit = fields
            if !saved.isEmpty { fields = saved }
            if fields["_editContext"] == nil { fields["_editContext"] = editContext }
        }
    }

    private var editContext: String {
        reportEditContext(record)
    }

    var editProblem: String {
        guard route.page == .edit else { return "" }
        if !editFailure.isEmpty { return editFailure }
        if let context = fields["_editContext"], context != editContext {
            return ReportStrings.originalChanged
        }
        return workspace.editLinkIssue(record, route) ?? ""
    }

    var editChanged: Bool {
        route.page == .edit && !originalEdit.isEmpty && changedReportEdits(originalEdit, fields)
    }

    func leaveEditor() {
        perform { [self] in
            try workspace.saveDraft(route.draft, fields: nil)
            clearForm()
            try await open(reportDestination, replace: true)
        }
    }

    private func clearHandoff() {
        record = [:]
        results = [:]
        reportLinks = nil
        reportEquipment = [:]
    }

    /// Only perform the clipboard write on the same foreground screen. A
    /// different revision is displayed for review and needs a second tap.
    func copyReport(customer: Bool, copy: @escaping @MainActor (String) -> Bool) {
        let shown = route
        let foreground = activity
        let previous = ReportHandoff(record, evidence)
        guard shown.page == .report, shown.id == previous.id,
            let text = previous.text(customer: customer, offline: workspace.offline)
        else { return }
        perform { [self] in
            guard activity == foreground, route == shown else { return }
            copyResult = nil
            try workspace.expireIfNeeded()
            let response: Record?
            do { response = workspace.offline ? nil : try await workspace.get(shown.path, save: false) } catch {
                if route == shown, let issue = error as? ServiceError, [403, 404, 410].contains(issue.status) {
                    clearHandoff()
                }
                throw error
            }
            guard activity == foreground, route == shown, previous == ReportHandoff(record, evidence) else {
                return
            }
            // A receipt or a refusal can arrive while the report is open, even
            // if the phone has since lost coverage. Never copy from the view alone.
            let cached = try workspace.cached(shown.path)
            guard let saved = workspace.handoffSource(cached, shown, previous) else {
                clearHandoff()
                throw ServiceError(OfficeStrings.verifyFailed)
            }
            let local = record.flag("saved") ? saved.adding(["saved": true]) : saved
            if ReportHandoff(local, evidence) != previous {
                record = workspace.offline ? saved.adding(["saved": true]) : local
                notice = OfficeStrings.savedChanged
                try await prepareReport()
                return
            }
            guard let response else {
                guard !customer else { return }
                copyResult = CopyFeedback(target: .office, copied: copy(text))
                return
            }
            guard let latest = workspace.handoffSource(response, shown, previous) else {
                throw ServiceError(OfficeStrings.verifyFailed)
            }
            let fresh = ReportHandoff(latest, evidence)
            try workspace.store(shown.path, latest)
            record = latest
            guard fresh == previous else {
                if customer && fresh.current != true {
                    notice =
                        fresh.current == false
                        ? OfficeStrings.copiedEarlier
                        : OfficeStrings.copiedUnconfirmed
                } else {
                    notice = OfficeStrings.changed
                }
                try await prepareReport()
                return
            }
            copyResult = CopyFeedback(target: customer ? .customer : .office, copied: copy(text))
        }
    }
}
