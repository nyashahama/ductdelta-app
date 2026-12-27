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
                    feedback = copyLocally(text) ? "Symptom copied" : "Couldn’t copy the symptom. Try again."
                    UIAccessibility.post(notification: .announcement, argument: feedback)
                } label: {
                    Image(systemName: "doc.on.doc").foregroundStyle(Color.onSecondary).fieldTapTarget()
                }.buttonStyle(.plain).accessibilityLabel("Copy symptom")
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
            }.accessibilityLabel("Show full symptom").accessibilityValue(preview)
        } else if !inLog && !expanded {
            ShortVisitSymptom(text: text).id(text)
        } else {
            copy(expanded ? text : preview, inLog ? .ink : .muted, inLog ? 16 : 15).textSelection(.enabled)
            if expanded || text != preview {
                action(expanded ? "Show less" : "Show full symptom", primary: false) { expanded.toggle() }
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
            action("Show earlier entries (\(log.remaining) remaining)", primary: false) {
                limit += VisitLog.batchSize
            }
        }
    }
}

extension FieldScreen {
    func displayUnit(_ key: String) -> String { m.specs[key]?.label ?? key }
    func observe(_ kind: String, _ payload: Record) {
        m.submit(event(route.id, kind, payload), Route(.visit, route.id, route.context))
    }

    @ViewBuilder private func compareReading(_ review: EarlierReading) -> some View {
        kicker("Step " + String(review.step) + " · Already answered")
        heading(review.title)
        panel {
            kicker("Draft on this phone")
            copy(review.value + " " + displayUnit(review.unit), .ink, 24, true)
            Divider()
            kicker("Recorded on the visit")
            copy([review.recorded, displayUnit(review.recordedUnit)].joinedNonEmpty(" "), .ink, 24, true)
        }
        copy("Your draft hasn’t been sent. Discarding it leaves the recorded response unchanged.")
        action("Keep draft") { m.back() }
        link("View visit", "list.bullet") { m.go(.visit, route.id, route.context) }
        Confirm(
            "Discard draft", "Remove this reading from this phone? The recorded response stays on the visit.",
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
        if session.id != route.id || session.str("job_id") != route.context {
            warning("This visit doesn’t match the job. Return to the work order.", danger: true)
        } else if route.page == .reading {
            if active, !stopped, let card, card.str("kind") == "test", card.int("seq") == route.version {
                ReadingInstrument(m: m, card: card)
            } else if let review = workspace.earlierReading(route, m.currentWork, m.record) {
                compareReading(review)
            } else {
                warning("The check changed. Update the visit to check for a recorded response.")
                action("Update visit") { m.perform { try await m.load() } }
                link("View visit", "list.bullet") { m.go(.visit, route.id, route.context) }
            }
        } else {
            let symptom = events.first { $0.str("kind") == "symptom" }?.obj("payload").str("text") ?? ""
            let missing = !stopped && missingStep(session)
            if active {
                VStack(alignment: .leading, spacing: 3) {
                    let identity = visitUnit(unit)
                    Text(identity.title).font(.custom("Geist-SemiBold", size: 20)).foregroundStyle(Color.ink)
                        .lineLimit(2).accessibilityAddTraits(.isHeader)
                    if !identity.caption.isEmpty {
                        copy(identity.caption, .ink, 15, true).accessibilityLabel(identity.spoken)
                    }
                    if !symptom.isEmpty { VisitSymptom(text: symptom, inLog: false) }
                }
            } else {
                if !symptom.isEmpty { VisitSymptom(text: symptom, inLog: false) }
                kicker(visitRecordLabel(status, evidence: route.page == .evidence))
                let identity = LogEquipment(session, m.currentWork, m.user.id)
                copy(identity.label)
                if identity.changed {
                    warning("The equipment on this job has changed since diagnosis.")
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
                warning("Safety concern reported. Do not perform this check. Consult your lead.", danger: true)
            } else if active, !correcting, !missing, let card {
                ForEach(Array(card.strings("safety").enumerated()), id: \.offset) { _, message in warning(message) }
            }
            if !correcting, let latest { lastResult(latest) }
            if correcting {
                correction(latest)
            } else if !stopped {
                if active && missing {
                    warning("A newer check is missing. Update this visit before following instructions.")
                    action("Update visit") { m.perform { try await m.load() } }
                } else if active, let card {
                    step(card).id(card.int("seq"))
                } else if active, let cause = acceptedCause(session) {
                    panel(.sky) {
                        kicker("Cause confirmed")
                        heading(cause, 21)
                        copy("Record the work you completed and how you checked the result.")
                    }
                } else if active && awaitingCheck(session) {
                    VisitProgress(model: m, id: route.id, job: route.context)
                } else if active && events.contains(where: { $0.flag("pending") || $0.str("kind") == "pending" }) {
                    warning("Waiting to sync this visit.")
                } else if active {
                    warning(
                        "Guidance paused. There’s no verified next check. Consult your lead or record your own findings."
                    )
                    if events.last?.str("kind") == "error" {
                        action("Try guidance again", primary: false) { observe("resumed", [:]) }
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
            if route.page != .log { heading("Visit log", 21) }
            VisitEntries(events: events) { row, transcript in
                logRow(row, events: events, transcript: transcript, active: active, stopped: stopped || missing)
            }
            if active && !correcting, let target = m.visitTarget {
                heading("End diagnosis", 20)
                options(endReasons, field("end")) { set("end", $0) }
                if !field("end").isEmpty {
                    let review = VisitEnding(target, m.fields, workspace.drafts)
                    if review.reason == "escalated" {
                        copy("This records the contact. It won’t send a lead request.")
                    }
                    input("endNote", "End note", "Optional", lines: 2)
                    if !review.problem.isEmpty {
                        warning(review.problem, danger: true)
                    } else {
                        Confirm(review.label, review.detail, danger: true) { m.endVisit(review) }.id(review)
                    }
                }
            }
        }
    }

    func attach(_ bytes: Data, _ kind: String, _ details: Record) {
        m.perform {
            try workspace.attach(
                route.id, bytes: bytes, kind: kind, details: details, draft: route.draft, fields: m.fields)
            m.clearForm()
            if let row = workspace.queue.last { try await m.finishSave([row], route) }
        }
    }

    @ViewBuilder var tools: some View {
        link("Ask a lead", "envelope") { m.go(.help, route.id) }
        if let target = m.visitTarget {
            link("Plan a follow-up", "calendar") { m.visitDestination(.plan, target) }
            link(workspace.repairLinks(m.currentWork).title, "wrench") { m.visitDestination(.repair, target) }
            heading("Visit notes", 21)
            input("note", "Observation", "Add a private visit note", lines: 2)
            let note = VisitText(field("note"))
            if !note.problem.isEmpty { warning(note.problem, danger: true) }
            action("Save note", primary: false, enabled: note.enabled) { m.saveNote(target) }
        }
        Photo(m: m, purpose: .visitNote)
        let card = currentCard(workspace.displayVisit(data))
        if !["ask", "inspect"].contains(card?.str("kind") ?? "") {
            Voice(purpose: .note) { bytes, duration in attach(bytes, "audio", ["duration_ms": duration]) }
                .id(card?.int("seq") ?? 0)
        }
    }

    @ViewBuilder func unsentAnswers(_ current: Int?, _ active: Bool) -> some View {
        let kept = m.fields.keys.filter {
            $0.hasPrefix("answer-") && !field($0).isEmpty && $0 != "answer-" + String(current ?? 0)
        }
        ForEach(kept.sorted(), id: \.self) { name in
            panel(.sky) {
                kicker("Unsent answer · Earlier step")
                copy(field(name), .ink).textSelection(.enabled)
                copy("The step changed. Your text has not been sent.")
                if active {
                    action("Save as visit note", primary: false) {
                        m.submit(event(route.id, "note", ["text": field(name)]).adding(["input": name]))
                    }
                }
                link("Dismiss unsent answer", danger: true) { set(name, "") }
            }
        }
    }

    func logRow(_ row: Record, events: [Record], transcript: String, active: Bool, stopped: Bool) -> some View {
        let p = row.obj("payload")
        let kind = row.str("kind")
        let content = kind == "correction" ? p.obj("replacement") : p
        let q = content.obj("quantity")
        let quantity = (q["value"] as? NSNumber).map { $0.stringValue + " " + displayUnit(q.str("unit")) } ?? ""
        let text = [
            content.str("text"), content.str("choice"), content.str("caption"),
            kind == "abandoned" ? endReason(content.str("reason")) : content.str("reason").words,
            quantity,
        ].joinedNonEmpty()
        return panel {
            let title = kind == "audio" ? voiceTitle(p) : kind == "abandoned" ? "Diagnosis ended" : kind.words
            kicker(
                [title, row.flag("pending") ? "Waiting to sync" : m.format(row.str("created_at"))].joinedNonEmpty())
            if kind == "audio" {
                copy(transcript.fallback(active ? "Waiting for transcription." : "Transcript unavailable."), .ink)
                    .textSelection(.enabled)
            } else if kind == "step_card" {
                let trusted = reviewedCard(row)
                copy(stopped ? "Guidance withheld" : trusted?.str("title") ?? "Guidance withheld", .ink, 16, true)
            } else if kind == "symptom" && !text.isEmpty {
                VisitSymptom(text: text, inLog: true)
            } else if !text.isEmpty {
                copy(text, .ink).textSelection(.enabled)
            }
            if ["feedback", "abandoned"].contains(kind), !p.str("note").isEmpty {
                copy(p.str("note"), .ink).textSelection(.enabled)
            }
            evidenceImages(row, events)
        }
    }

    @ViewBuilder private func evidenceImages(_ row: Record, _ events: [Record]) -> some View {
        ForEach(0..<photoCount(row), id: \.self) { index in
            if let group = photoGallery(route.id, events, row, index + 1, workspace.queue) {
                link("View " + group.label.lowercased(), "photo") { gallery = group }
            }
        }
    }

    @ViewBuilder func step(_ card: Record) -> some View {
        let seq = card.int("seq")
        let kind = card.str("kind")
        let expected = card.obj("expected")
        kicker("Step \(card.int("step"))  /  \(kind.words)")
        heading(card.str("title"), 28)
        copy(card.str("instruction"), .ink, 18)
        let unit = preferredUnit(expected.str("unit"), m.company.str("unit_system"))
        if let scale = meterScale(expected, unit, nil) {
            panel(.sky) {
                kicker("Expected")
                heading(scale.expected(displayUnit(unit)))
            }
        }
        if kind == "conclude" {
            let proposal = card.obj("conclusion")
            panel(.navy) {
                kicker("Proposed cause", .accentMint)
                heading(proposal.str("cause"), 22, .white)
                copy(proposal.str("action"), .white)
                ForEach(proposal.rows("parts").indices, id: \.self) { index in
                    let part = proposal.rows("parts")[index]
                    copy([part.str("part_number"), part.str("description")].joinedNonEmpty(), .sky)
                }
            }
            Confirm(
                "Accept cause",
                "Confirm your finding. Work performed and service checks must be entered separately."
            ) {
                m.decide(seq, true)
            }
            let rejection = StepDraft(seq).rejection
            input(rejection, "If you disagree, explain why", lines: 2)
            action("Reject and continue", primary: false, enabled: !field(rejection).isEmpty) {
                m.decide(seq, false)
            }
        } else {
            if kind == "test" { action("Enter reading") { m.go(.reading, route.id, route.context, seq) } }
            ForEach(card.strings("choices"), id: \.self) { choice in
                action(choice, primary: false) { observe("answer", ["for_card_seq": seq, "choice": choice]) }
            }
            if kind != "test" {
                let name = "answer-\(seq)"
                let waiting = waitingForSpeech(workspace.displayVisit(data), seq)
                if waiting { warning("Voice answer saved. You can type instead while transcription is pending.") }
                input(name, waiting ? "Type answer" : "Your answer", lines: 2)
                let answer = VisitText(field(name))
                if !answer.problem.isEmpty { warning(answer.problem, danger: true) }
                action("Submit answer", enabled: answer.enabled) {
                    observe("answer", ["for_card_seq": seq, "text": field(name)])
                }
                if !waiting {
                    Voice(purpose: .answer) { bytes, duration in
                        attach(bytes, "audio", ["duration_ms": duration, "for_card_seq": seq])
                    }.id(seq)
                }
                if kind == "inspect" {
                    copy("Photo answer", .ink, 16, true)
                    Photo(m: m, purpose: .inspect(seq)).id(seq)
                }
            }
            link("Skip or report a concern", "exclamationmark.triangle") { showSkip.toggle() }
            if showSkip { skip(seq) }
        }
        ForEach(card.rows("citations").indices, id: \.self) { index in
            let ref = card.rows("citations")[index]
            link(ref.str("label").fallback("Verified reference"), "info.circle", ref.str("claim")) {
                m.go(ref.str("source") == "page" ? .document : .report, ref.id)
            }
        }
        if !card.rows("hypotheses").isEmpty { link("Possible causes", "list.bullet") { showCauses.toggle() } }
        if showCauses {
            ForEach(card.rows("hypotheses").indices, id: \.self) { index in
                copy(card.rows("hypotheses")[index].str("cause"))
            }
        }
    }

    @ViewBuilder private func flagProposal(_ target: ProposalFeedback) -> some View {
        link("Report a problem or safety risk", "exclamationmark.shield") { showSkip.toggle() }
        if showSkip {
            copy("Choose a reason. An unsafe suggestion stops guided checks for this visit.")
            let reason = field(target.reason)
            options(ProposalFeedback.reasons.map { ($0, $0.words) }, reason) { set(target.reason, $0) }
            input(target.note, "Details (optional)", "Up to 1,000 characters", lines: 2)
            let unsafe = reason == "unsafe_suggestion"
            action(
                unsafe ? "Stop and report safety concern" : "Send feedback", primary: false, danger: unsafe,
                enabled: ProposalFeedback.reasons.contains(reason)
            ) { m.sendProposalFeedback(target) }
        }
    }

    @ViewBuilder func skip(_ seq: Int) -> some View {
        let draft = StepDraft(seq)
        let visit = workspace.displayVisit(data)
        let generation = workspace.epoch
        let skipped = draft.report("skip", visit, m.fields)
        let feedback = draft.report("feedback", visit, m.fields)
        options(StepDraft.skips.map { ($0, $0.words) }, field(draft.skip)) { set(draft.skip, $0) }
        input(draft.details, "Details (optional)", "Up to 1,000 characters")
        let risk = skipped?.reason == "unsafe"
        action(
            risk ? "Stop and skip unsafe check" : "Skip check", primary: false, danger: risk,
            enabled: skipped != nil
        ) {
            if let skipped { m.sendStepReport(skipped, generation) }
        }
        options(StepDraft.reasons.map { ($0, $0.words) }, field(draft.feedback)) { set(draft.feedback, $0) }
        let unsafe = feedback?.reason == "unsafe_suggestion"
        action(
            unsafe ? "Stop and report safety concern" : "Request another check", primary: false, danger: unsafe,
            enabled: feedback != nil
        ) {
            if let feedback { m.sendStepReport(feedback, generation) }
        }
    }

    @ViewBuilder private func unsentReasons(_ card: Record?, _ proposal: ProposalFeedback?) -> some View {
        ForEach(unsentStepFields(m.fields, card, proposal), id: \.seq) { draft in
            panel(.sky) {
                kicker(draft.seq == 0 ? "Unsent details · Unknown step" : "Unsent details · Earlier step")
                copy(draft.text, .ink).textSelection(.enabled)
                link("Dismiss unsent details", danger: true) { draft.names.forEach { set($0, "") } }
            }
        }
    }

    private func lastResult(_ latest: VisitCorrection) -> some View {
        let label = "Correct last result"
        let result =
            latest.unit.isEmpty
            ? "Last answer · " + singleLine(latest.text)
            : "Last reading · \(latest.text) \(displayUnit(latest.unit))"
        return Button {
            m.editingResult = latest
            m.focusRequest = latest.field
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "pencil").foregroundStyle(Color.onSecondary).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    copy(result, .ink, 16, true).lineLimit(latest.unit.isEmpty ? 3 : nil)
                    copy(label, .onSecondary, 15, true)
                }
            }.padding(.horizontal, 14).padding(.vertical, 10)
                .background(Color.mist, in: RoundedRectangle(cornerRadius: 16))
        }.buttonStyle(.plain).accessibilityLabel(label).accessibilityValue(result)
    }

    @ViewBuilder private func correction(_ latest: VisitCorrection?) -> some View {
        if let edit = m.editingResult {
            heading("Correct last result", 21)
            if let latest {
                kicker("Saved result")
                copy([latest.text, displayUnit(latest.unit)].joinedNonEmpty(" "), .ink).textSelection(.enabled)
            }
            let selected = edit.selectedUnit(m.fields)
            if latest?.matches(edit) != true {
                warning("The result changed. Your correction has not been sent.")
                kicker("Your unsent edit")
                copy(
                    [field(edit.field), displayUnit(selected)].joinedNonEmpty(" ").fallback("No changes entered."),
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
                    input(edit.field, "Correct reading (\(displayUnit(selected)))")
                    if !units.contains(selected)
                        || (!field(edit.field).isEmpty && m.specs[selected]?.parse(field(edit.field)) == nil)
                    {
                        warning("Check the value and unit.", danger: true)
                    }
                } else {
                    input(edit.field, "Correct answer", lines: 3)
                }
                let shown = edit.entry(m.fields, m.specs)
                if let shown, shown.unusual {
                    Confirm(
                        "Confirm unusual correction",
                        "Save \(shown.text) \(displayUnit(shown.unit)) outside the usual range?"
                    ) {
                        m.saveCorrection(edit, shown: shown, confirmed: true)
                    }.id(shown)
                } else {
                    action("Save correction", primary: false, enabled: shown != nil) {
                        if let shown { m.saveCorrection(edit, shown: shown) }
                    }
                }
            }
            link("Back to visit", "chevron.left") { m.closeCorrection() }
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
                kicker("Unsent correction · Earlier result")
                copy([field(name), displayUnit(field("unit-" + name))].joinedNonEmpty(" "), .ink).textSelection(
                    .enabled)
                link("Dismiss unsent correction", danger: true) {
                    set(name, "")
                    set("unit-" + name, "")
                }
            }
        }
    }
}
