import SwiftUI
import UIKit

// A short, selectable Text can expose a one-line hit area. Keep the
// symptom readable as ordinary text and give copying its own full target.
private struct ShortVisitSymptom: View {
    let text: String
    @State private var feedback = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 8) {
                copy(text, .muted, 15)
                Button {
                    feedback = copyLocally(text) ? VisitStrings.symptomCopied : VisitStrings.copyFailed
                    UIAccessibility.post(notification: .announcement, argument: feedback)
                } label: {
                    Image(systemName: "doc.on.doc").foregroundStyle(Color.onSecondary).fieldTapTarget()
                }.buttonStyle(.plain).accessibilityLabel(VisitStrings.copySymptom)
            }
            if !feedback.isEmpty { copy(feedback, .ink, 15, true) }
        }
    }
}

struct VisitSymptom: View {
    let text: String
    let inLog: Bool
    @State private var expanded = false

    var body: some View {
        let preview = visitSymptomPreview(text)
        if !inLog && !expanded && (text != preview || text.count > 48) {
            Button {
                expanded = true
            } label: {
                HStack {
                    copy(preview, .muted, 15).lineLimit(2)
                    Image(systemName: "chevron.down").accessibilityHidden(true)
                }.frame(minHeight: 48).contentShape(Rectangle())
            }.accessibilityLabel(VisitStrings.showFull).accessibilityValue(preview)
        } else if !inLog && !expanded {
            ShortVisitSymptom(text: text).id(text)
        } else {
            copy(expanded ? text : preview, inLog ? .ink : .muted, inLog ? 16 : 15).textSelection(.enabled)
            if expanded || text != preview {
                action(expanded ? VisitStrings.showLess : VisitStrings.showFull, primary: false) {
                    expanded.toggle()
                }
            }
        }
    }
}

private struct VisitEntries<Row: View>: View {
    let events: [Record]
    let render: (Record, String) -> Row
    @State private var limit = VisitLog.batchSize

    var body: some View {
        let log = VisitLog(events, limit: limit)
        LazyVStack(alignment: .leading, spacing: 12) {
            ForEach(log.indices, id: \.self) { index in
                let row = events[index]
                render(row, log.transcripts[row.int("seq")] ?? "")
            }
        }
        if log.remaining > 0 {
            action(VisitStrings.earlierEntries(log.remaining), primary: false) {
                limit += VisitLog.batchSize
            }
        }
    }
}

// The task selector stays distinct from the reason buttons underneath.
// Scale the minimum width with Dynamic Type so long labels can stack.
private struct StepActions: View {
    let current: StepAction
    let select: (StepAction) -> Void
    @ScaledMetric(relativeTo: .body) private var minimumWidth: CGFloat = 156

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 4) { items(minimum: minimumWidth) }
            VStack(spacing: 4) { items(minimum: 0) }
        }
        .padding(4).background(Color.sunken, in: RoundedRectangle(cornerRadius: 16))
        .accessibilityElement(children: .contain)
    }

    private func items(minimum: CGFloat) -> some View {
        ForEach(StepAction.allCases, id: \.rawValue) { choice in
            let active = choice == current
            let shape = RoundedRectangle(cornerRadius: 12)
            Button {
                select(choice)
            } label: {
                HStack(spacing: 5) {
                    if active {
                        Image(systemName: "checkmark").font(.system(size: 15, weight: .semibold))
                            .accessibilityHidden(true)
                    }
                    Text(choice.label).font(.custom("Geist-SemiBold", size: 15))
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                }
                .foregroundStyle(active ? Color.onSecondary : .ink)
                .padding(.horizontal, 6).padding(.vertical, 9)
                .frame(minWidth: minimum, maxWidth: .infinity, minHeight: 48)
                .background(active ? Color.white : .clear, in: shape)
                .overlay(shape.strokeBorder(active ? Color.cobalt : .clear, lineWidth: 1.5))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityAddTraits(active ? .isSelected : [])
        }
    }
}

extension FieldScreen {
    func displayUnit(_ key: String) -> String { m.specs[key]?.label ?? key }

    @ViewBuilder private func compareReading(_ review: EarlierReading) -> some View {
        kicker(VisitStrings.answered(review.step))
        heading(review.title)
        panel {
            kicker(VisitStrings.localDraft)
            copy(review.value + " " + displayUnit(review.unit), .ink, 24, true)
            Divider()
            kicker(VisitStrings.recorded)
            copy([review.recorded, displayUnit(review.recordedUnit)].joinedNonEmpty(" "), .ink, 24, true)
        }
        copy(VisitStrings.discardInfo)
        action(NewJobStrings.keep) { m.back() }
        link(VisitStrings.view, "list.bullet") { m.go(.visit, route.id, route.context) }
        Confirm(
            DraftStrings.discard, VisitStrings.confirmDiscard,
            danger: true
        ) {
            m.perform {
                guard m.flush() else { return }
                try workspace.discardEarlierReading(review, route, m.currentWork, m.record)
                m.clearForm()
                try await m.open(Route(.visit, route.id, route.context), replace: true)
            }
        }.id(review)
    }

    @ViewBuilder var visit: some View {
        let readOnly = [.evidence, .log].contains(route.page)
        let session = workspace.displayVisit(data, readOnly: readOnly)
        let card = currentCard(session)
        let events = session.rows("events")
        let status = session.str("status")
        let unit = m.currentWork.obj("asset")
        let active =
            !readOnly && unit.id == m.currentWork.str("asset_id")
            && visitWritable(m.currentWork, session, m.user.id, workspace.queue)
        let stopped = events.contains(where: safetyStop)
        let delivery = VisitDelivery(session, workspace.queue)
        if session.id != route.id || session.str("job_id") != route.context {
            warning(VisitStrings.wrongJob, danger: true)
        } else if route.page == .reading {
            if active, !stopped, let card, card.str("kind") == "test", card.int("seq") == route.version {
                ReadingInstrument(m: m, card: card)
            } else if stopped {
                warning(VisitStrings.safetyStop, danger: true)
                copy(delivery.safety, .ink, 16, true)
                link(VisitStrings.view, "list.bullet") { m.go(.visit, route.id, route.context) }
            } else if let review = workspace.earlierReading(route, m.currentWork, m.record) {
                compareReading(review)
            } else {
                warning(VisitStrings.checkChanged)
                action(VisitStrings.update) { m.perform { try await m.load() } }
                link(VisitStrings.view, "list.bullet") { m.go(.visit, route.id, route.context) }
            }
        } else {
            let symptom = events.first { $0.str("kind") == "symptom" }?.obj("payload").str("text") ?? ""
            let missing = !stopped && missingStep(session)
            if active {
                VStack(alignment: .leading, spacing: 3) {
                    let identity = visitUnit(unit)
                    Text(identity.title).font(.custom("Geist-SemiBold", size: 20)).foregroundStyle(Color.ink)
                        .lineLimit(2).accessibilityAddTraits(.isHeader)
                    let caption = identity.caption
                    if !caption.isEmpty {
                        ViewThatFits(in: .horizontal) {
                            copy(caption, .ink, 15, true).fixedSize(horizontal: true, vertical: true)
                            copy(identity.stackedCaption, .ink, 15, true)
                        }
                        .accessibilityLabel(identity.spoken)
                    }
                    if !symptom.isEmpty { VisitSymptom(text: symptom, inLog: false) }
                }
            } else {
                if !symptom.isEmpty { VisitSymptom(text: symptom, inLog: false) }
                kicker(visitRecordLabel(status, evidence: route.page == .evidence))
                let identity = LogEquipment(session, m.currentWork, m.user.id)
                copy(identity.label)
                if identity.changed {
                    warning(VisitStrings.unitChanged)
                }
            }
            let canCorrect =
                active && !missing
                && !workspace.queue.contains {
                    $0.str("resource_id") == route.id && $0["error"] != nil
                }
            let candidate = canCorrect ? latestResult(events) : nil
            let latest: VisitCorrection? = candidate.flatMap {
                $0.unit.isEmpty || m.specs[$0.unit] != nil ? $0 : nil
            }
            let correcting = canCorrect && m.editingResult != nil
            if stopped {
                warning(VisitStrings.safetyStop, danger: true)
                copy(delivery.safety, .ink, 16, true)
            } else if active, !correcting, !missing, let card {
                ForEach(Array(card.strings("safety").enumerated()), id: \.offset) { _, message in warning(message) }
            }
            if !correcting, let latest { lastResult(latest) }
            if correcting {
                correction(latest)
            } else if !stopped {
                if active && missing {
                    warning(VisitStrings.missingStep)
                    action(VisitStrings.update) { m.perform { try await m.load() } }
                } else if active, let card {
                    step(card).id(card.int("seq"))
                } else if active, let cause = acceptedCause(session) {
                    panel(.sky) {
                        kicker(VisitStrings.causeConfirmed)
                        heading(cause, 21)
                        copy(VisitStrings.recordWork)
                    }
                } else if active && awaitingCheck(session) {
                    VisitProgress(model: m, id: route.id, job: route.context)
                } else if active && events.contains(where: { $0.flag("pending") || $0.str("kind") == "pending" }) {
                    warning(VisitStrings.waitingSync)
                } else if active {
                    warning(
                        VisitStrings.paused
                    )
                    if events.last?.str("kind") == "error" {
                        action(VisitStrings.tryAgain, primary: false) { m.submit(event(route.id, "resumed", [:])) }
                    }
                }
            }
            let proposal = active && !correcting ? proposalFeedback(session) : nil
            if let proposal { flagProposal(proposal).id(proposal.reason) }
            if !readOnly && !correcting {
                unsentAnswers(card?.int("seq"), active)
                unsentReasons(active ? card : nil, proposal)
            }
            if active && !correcting { tools }
            if active && !correcting { unsentCorrections(latest?.field) }
            if route.page != .log { heading(Page.log.title, 21) }
            VisitEntries(events: events) { row, transcript in
                logRow(
                    row, events: events, transcript: transcript, status: delivery.status(row),
                    active: active, stopped: stopped || missing)
            }
            if active && !correcting, let target = m.visitTarget {
                heading(VisitStrings.end, 20)
                options(endReasons, field("end")) { set("end", $0) }
                if !field("end").isEmpty {
                    let review = VisitEnding(target, m.fields, workspace.drafts)
                    if review.reason == "escalated" {
                        copy(EndVisitStrings.escalationHint)
                    }
                    input("endNote", EndVisitStrings.note, NewJobStrings.optional, lines: 2)
                    if !review.problem.isEmpty {
                        warning(review.problem, danger: true)
                    } else {
                        Confirm(review.label, review.detail, danger: true) { m.endVisit(review) }.id(review)
                    }
                }
            }
        }
    }

    @ViewBuilder func visitVoice(_ seq: Int? = nil) -> some View {
        if let take = VisitCapture(m.visitTarget, data, seq) {
            Voice(purpose: seq == nil ? .note : .answer) { bytes, duration in
                m.saveRecording(take, bytes, duration)
            }.id(take)
        }
    }

    @ViewBuilder var tools: some View {
        link(Page.help.title, "envelope") { m.go(.help, route.id) }
        if let target = m.visitTarget {
            link(ReportStrings.followUp, "calendar") { m.visitDestination(.plan, target) }
            link(workspace.repairLinks(m.currentWork).title, "wrench") { m.visitDestination(.repair, target) }
            heading(VisitStrings.notes, 21)
            input("note", VisitStrings.noteEntry, lines: 2, shortLabel: VisitStrings.noteHint)
            let note = VisitText(field("note"))
            if !note.problem.isEmpty { warning(note.problem, danger: true) }
            action(VisitStrings.saveNote, primary: false, enabled: note.enabled) { m.saveNote(target) }
            if let source = VisitCapture(target, data) { Photo(m: m, purpose: .visit(source)) }
        }
        let card = currentCard(workspace.displayVisit(data))
        if !["ask", "inspect"].contains(card?.str("kind") ?? "") { visitVoice() }
    }

    @ViewBuilder func unsentAnswers(_ current: Int?, _ active: Bool) -> some View {
        let kept = m.fields.keys.filter {
            $0.hasPrefix("answer-") && !field($0).isEmpty && $0 != "answer-" + String(current ?? 0)
        }
        ForEach(kept.sorted(), id: \.self) { name in
            panel(.sky) {
                kicker(VisitStrings.earlierAnswer)
                copy(field(name), .ink).textSelection(.enabled)
                copy(VisitStrings.unsentAnswer)
                if active, let target = m.visitTarget {
                    action(VisitStrings.saveAsNote, primary: false) {
                        m.saveNote(target, input: name)
                    }
                }
                link(VisitStrings.dismissAnswer, danger: true) { set(name, "") }
            }
        }
    }

    func logRow(
        _ row: Record, events: [Record], transcript: String, status: String?, active: Bool, stopped: Bool
    ) -> some View {
        let kind = row.str("kind")
        let entry = VisitLogEntry(row, specs: m.specs)
        let text = entry.text
        return panel {
            kicker(
                [entry.title, status ?? m.format(row.str("created_at"))]
                    .joinedNonEmpty())
            if kind == "audio" {
                copy(
                    transcript.fallback(active ? VisitStrings.awaitingTranscript : VisitStrings.transcriptFailed),
                    .ink
                )
                .textSelection(.enabled)
            } else if kind == "step_card" {
                let trusted = reviewedCard(row)
                copy(
                    stopped ? VisitStrings.withheld : trusted?.str("title") ?? VisitStrings.withheld, .ink, 16, true
                )
            } else if kind == "symptom" && !text.isEmpty {
                VisitSymptom(text: text, inLog: true)
            } else if !text.isEmpty {
                copy(text, .ink).textSelection(.enabled)
            }
            if !entry.note.trimmed.isEmpty {
                copy(entry.note, .ink).textSelection(.enabled)
            }
            evidenceImages(row, events)
        }
    }

    @ViewBuilder private func evidenceImages(_ row: Record, _ events: [Record]) -> some View {
        ForEach(0..<photoCount(row), id: \.self) { index in
            if let group = photoGallery(route.id, events, row, index + 1, workspace.queue) {
                link(VisitStrings.viewGroup(group.label.lowercased()), "photo") { gallery = group }
            }
        }
    }

    @ViewBuilder private func quickAnswers(_ choices: [String], _ entry: StepEntry) -> some View {
        if !choices.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                copy(VisitStrings.quickAnswer, .ink, 15, true)
                let buttons = ForEach(choices, id: \.self) { choice in
                    action(choice, primary: false) { m.submitStep(entry, .choice(choice)) }
                }
                if choices.count == 2 && textSize < .xxLarge {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 12) { buttons }
                        VStack(spacing: 10) { buttons }
                    }
                } else {
                    buttons
                }
            }
        }
    }

    @ViewBuilder func step(_ card: Record) -> some View {
        let seq = card.int("seq")
        let kind = card.str("kind")
        let expected = card.obj("expected")
        VStack(alignment: .leading, spacing: 8) {
            kicker(VisitStrings.stepTitle(card.int("step"), VisitStrings.stepKind(kind)))
            heading(card.str("title"), 28)
            copy(card.str("instruction"), .ink, 18)
            let unit = preferredUnit(expected.str("unit"), m.company.str("unit_system"))
            if let scale = meterScale(expected, unit, nil) {
                ExpectedReading(scale: scale, unitLabel: displayUnit(unit))
            }
        }
        if kind == "conclude" {
            let proposal = card.obj("conclusion")
            panel(.navy) {
                kicker(VisitStrings.proposal, .accentMint)
                heading(proposal.str("cause"), 22, .white)
                copy(proposal.str("action"), .white)
                ForEach(proposal.rows("parts").indices, id: \.self) { index in
                    let part = proposal.rows("parts")[index]
                    copy([part.str("part_number"), part.str("description")].joinedNonEmpty(), .sky)
                }
            }
            Confirm(
                VisitStrings.accept,
                VisitStrings.confirmFinding
            ) {
                m.decide(seq, true)
            }
            let rejection = StepDraft(seq).rejection
            input(rejection, VisitStrings.explain, lines: 2)
            action(VisitStrings.reject, primary: false, enabled: !field(rejection).isEmpty) {
                m.decide(seq, false)
            }
        } else {
            if kind == "test" { action(VisitStrings.reading) { m.go(.reading, route.id, route.context, seq) } }
            let entry = StepEntry(route, workspace.epoch, data, seq)
            let choices = card.strings("choices")
            quickAnswers(choices, entry)
            link(VisitStrings.skipOrReport, "exclamationmark.triangle", expanded: stepAction != nil) {
                dismissKeyboard()
                stepAction = stepAction == nil ? StepDraft(seq).firstAction(m.fields) : nil
            }
            if let stepAction { concern(seq, stepAction) }
            if kind != "test" {
                let name = "answer-\(seq)"
                let waiting = waitingForSpeech(workspace.displayVisit(data), seq)
                if waiting { warning(VisitStrings.voiceSaved) }
                input(name, waiting || !choices.isEmpty ? VisitStrings.type : VisitStrings.answer, lines: 2)
                let answer = VisitText(field(name))
                if !answer.problem.isEmpty { warning(answer.problem, danger: true) }
                action(VisitStrings.submit, enabled: answer.enabled) {
                    m.submitStep(entry, .text(answer.text))
                }
                if !waiting { visitVoice(seq) }
                if kind == "inspect", let source = VisitCapture(m.visitTarget, data, seq) {
                    copy(MediaStrings.answer, .ink, 16, true)
                    Photo(m: m, purpose: .visit(source)).id(source)
                }
            }
        }
        ForEach(card.rows("citations").indices, id: \.self) { index in
            let ref = card.rows("citations")[index]
            link(ref.str("label").fallback(VisitStrings.reference), "info.circle", ref.str("claim")) {
                m.go(ref.str("source") == "page" ? .document : .report, ref.id)
            }
        }
        if !card.rows("hypotheses").isEmpty {
            link(VisitStrings.causes, "list.bullet", expanded: showCauses) { showCauses.toggle() }
        }
        if showCauses {
            ForEach(card.rows("hypotheses").indices, id: \.self) { index in
                copy(card.rows("hypotheses")[index].str("cause"))
            }
        }
    }

    @ViewBuilder private func flagProposal(_ target: ProposalFeedback) -> some View {
        link(VisitStrings.reportProblem, "exclamationmark.shield", expanded: showProposalFeedback) {
            showProposalFeedback.toggle()
        }
        if showProposalFeedback {
            copy(VisitStrings.reasonHint)
            let reason = field(target.reason)
            options(ProposalFeedback.reasons.map { ($0, VisitStrings.reason($0)) }, reason) {
                set(target.reason, $0)
            }
            input(target.note, VisitStrings.optionalDetails, VisitStrings.detailsHint, lines: 2)
            let unsafe = reason == "unsafe_suggestion"
            if unsafe { warning(VisitStrings.stopDetail, danger: true) }
            action(
                unsafe ? VisitStrings.stopAndReport : VisitStrings.sendFeedback, primary: false, danger: unsafe,
                enabled: ProposalFeedback.reasons.contains(reason)
            ) { m.sendProposalFeedback(target) }
        }
    }

    @ViewBuilder private func concern(_ seq: Int, _ mode: StepAction) -> some View {
        let draft = StepDraft(seq)
        let generation = workspace.epoch
        let report = draft.report(mode.rawValue, workspace.displayVisit(data), m.fields)
        let key = mode.field(draft)
        let unsafe = report?.stopsChecks == true
        StepActions(current: mode) { stepAction = $0 }
        heading(mode.question, 19)
        options(mode.reasons.map { ($0, VisitStrings.reason($0)) }, field(key)) { set(key, $0) }
        input(draft.details, VisitStrings.optionalDetails, VisitStrings.detailsHint, lines: 2)
        if unsafe { warning(VisitStrings.stopDetail, danger: true) }
        action(mode.button(report), primary: false, danger: unsafe, enabled: report != nil) {
            if let report { m.sendStepReport(report, generation) }
        }
    }

    @ViewBuilder private func unsentReasons(_ card: Record?, _ proposal: ProposalFeedback?) -> some View {
        ForEach(unsentStepFields(m.fields, card, proposal), id: \.seq) { draft in
            panel(.sky) {
                kicker(draft.seq == 0 ? VisitStrings.unknownDetails : VisitStrings.earlierDetails)
                copy(draft.text, .ink).textSelection(.enabled)
                link(VisitStrings.dismissDetails, danger: true) {
                    for name in draft.names { set(name, "") }
                }
            }
        }
    }

    private func lastResult(_ latest: VisitCorrection) -> some View {
        let label = CorrectionStrings.correct
        let result =
            latest.unit.isEmpty
            ? CorrectionStrings.lastAnswer(singleLine(latest.text))
            : CorrectionStrings.lastReading(latest.text, displayUnit(latest.unit))
        return Button {
            m.editingResult = latest
            m.focusRequest = latest.field
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "pencil").foregroundStyle(Color.onSecondary).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    ViewThatFits(in: .horizontal) {
                        copy(result.inline, .ink, 16, true).fixedSize(horizontal: true, vertical: true)
                        copy(result.stacked, .ink, 16, true).lineLimit(latest.unit.isEmpty ? 3 : nil)
                    }
                    copy(label, .onSecondary, 15, true)
                }
            }.padding(.horizontal, 14).padding(.vertical, 10)
                .background(Color.mist, in: RoundedRectangle(cornerRadius: 16))
        }.buttonStyle(.plain).accessibilityLabel(label).accessibilityValue(result.inline)
    }

    @ViewBuilder private func correction(_ latest: VisitCorrection?) -> some View {
        if let edit = m.editingResult {
            heading(CorrectionStrings.correct, 21)
            if let latest {
                kicker(CorrectionStrings.saved)
                copy([latest.text, displayUnit(latest.unit)].joinedNonEmpty(" "), .ink).textSelection(.enabled)
            }
            let selected = edit.selectedUnit(m.fields)
            if latest?.matches(edit) != true {
                warning(CorrectionStrings.changed)
                kicker(CorrectionStrings.edit)
                copy(
                    [field(edit.field), displayUnit(selected)].joinedNonEmpty(" ").fallback(
                        CorrectionStrings.noChanges),
                    .ink
                )
                .textSelection(.enabled)
            } else {
                if edit.value != nil {
                    let units = edit.units(m.specs)
                    if units.count > 1 || !units.contains(selected) {
                        options(units.map { ($0, displayUnit($0)) }, selected) { choice in
                            if m.fields[edit.field] == nil { set(edit.field, edit.text) }
                            set(edit.unitField, choice)
                        }
                    }
                    input(edit.field, CorrectionStrings.reading(displayUnit(selected)))
                    let entered = field(edit.field)
                    if let spec = m.specs[selected], units.contains(selected) {
                        if !entered.isEmpty, spec.parse(entered) == nil {
                            warning(spec.invalidEntry(entered).explanation, danger: true)
                        }
                    } else {
                        warning(CorrectionStrings.checkValue, danger: true)
                    }
                } else {
                    input(edit.field, CorrectionStrings.answer, lines: 3)
                }
                let shown = edit.entry(m.fields, m.specs)
                if let shown, shown.unusual {
                    Confirm(
                        CorrectionStrings.unusual,
                        CorrectionStrings.confirm(shown.text, displayUnit(shown.unit))
                    ) {
                        m.saveCorrection(edit, shown: shown, confirmed: true)
                    }.id(shown)
                } else {
                    action(CorrectionStrings.save, primary: false, enabled: shown != nil) {
                        if let shown { m.saveCorrection(edit, shown: shown) }
                    }
                }
            }
            link(CorrectionStrings.back, "chevron.left") { m.closeCorrection() }
        }
    }

    @ViewBuilder private func unsentCorrections(_ current: String?) -> some View {
        let names = Set(m.fields.keys.map { $0.hasPrefix("unit-correct-") ? String($0.dropFirst(5)) : $0 })
        let earlier = names.filter {
            ($0 == "correct" || $0.hasPrefix("correct-")) && $0 != current
                && (!field($0).isEmpty || !field("unit-" + $0).isEmpty)
        }
        ForEach(earlier.sorted(), id: \.self) { name in
            panel(.sky) {
                kicker(CorrectionStrings.earlier)
                copy([field(name), displayUnit(field("unit-" + name))].joinedNonEmpty(" "), .ink).textSelection(
                    .enabled)
                link(CorrectionStrings.dismiss, danger: true) {
                    set(name, "")
                    set("unit-" + name, "")
                }
            }
        }
    }
}
