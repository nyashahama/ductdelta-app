import SwiftUI

/// Both entry points edit the same visit draft. Focus belongs only to this sheet.
private struct VisitNoteSheet: View {
    let m: FieldModel
    @State private var editor: VisitNoteEditor
    @State private var openingDraft: Bool
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool
    @ScaledMetric(relativeTo: .body) private var line: CGFloat = 23

    init(m: FieldModel, target: VisitTools) {
        self.m = m
        _editor = State(initialValue: VisitNoteEditor(target))
        _openingDraft = State(initialValue: !(m.fields["note"] ?? "").isEmpty)
    }

    var body: some View {
        GeometryReader { viewport in
            content(
                VisitNoteLayout(
                    typing: focused, height: viewport.size.height, line: line, retry: m.draftWriteFailed))
        }
    }

    private func content(_ layout: VisitNoteLayout) -> some View {
        let input = editor
        let keepDraft = {
            _ = input.finish(.close, current: m.visitTarget, writeDraft: m.flush)
        }
        let entry = VisitText(m.field("note"))
        let text = Binding(
            get: { m.fields["note"] ?? "" },
            set: { value in
                if input.accepts(m.visitTarget) { m.set("note", value) }
            })
        return ScrollView {
            VStack(alignment: .leading, spacing: layout.compact ? 8 : 16) {
                HStack {
                    if focused && m.draftWriteFailed {
                        copy(DraftStrings.freeSpace, .danger, 16, true)
                            .accessibilityLabel(DraftStrings.noSpace)
                    } else {
                        ViewThatFits(in: .horizontal) {
                            heading(layout.title, layout.showsNoteInfo ? 23 : 20)
                                .fixedSize(horizontal: true, vertical: false)
                            heading(VisitStrings.noteTitle).accessibilityLabel(layout.title)
                        }.frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityIdentifier("visit-note-heading")
                    }
                    if focused {
                        Button {
                            focused = false
                        } label: {
                            toolbarIcon("keyboard.chevron.compact.down")
                        }.accessibilityLabel(CommonStrings.hideKeyboard)
                    }
                    Button {
                        keepDraft()
                        dismiss()
                    } label: {
                        toolbarIcon("xmark")
                    }.accessibilityLabel(VisitStrings.closeNote)
                }
                // If a long field shrinks after gaining focus, the caret can
                // stay on the last line with only the first lines in view.
                // Grow from a single line instead. Leave selection to iOS.
                TextField(
                    VisitStrings.observation, text: text,
                    prompt: Text(VisitStrings.noteHint).foregroundColor(.muted),
                    axis: .vertical
                )
                .lineLimit(openingDraft ? 1...1 : layout.lines)
                .focused($focused)
                .font(.custom("Geist-Regular", size: 17))
                .foregroundStyle(Color.ink)
                .padding(layout.compact ? 10 : 14)
                .frame(minHeight: 48)
                .overlay(
                    RoundedRectangle(cornerRadius: 14).stroke(focused ? Color.cobalt : .strongBorder, lineWidth: 2)
                )
                .accessibilityIdentifier("visit-note-input")
                if !entry.problem.isEmpty { warning(entry.problem, danger: true) }
                if m.draftWriteFailed {
                    if !focused { warning(DraftStrings.noSpace, danger: true) }
                    action(
                        CommonStrings.retryDraft, enabled: !m.busy,
                        shortLabel: layout.compact ? CommonStrings.retrySaving : nil
                    ) {
                        if input.accepts(m.visitTarget) { m.flush() }
                    }.accessibilityIdentifier("visit-note-retry")
                } else {
                    action(
                        VisitStrings.saveNote, enabled: entry.enabled && !m.busy,
                        shortLabel: layout.compact ? VisitStrings.saveNote : nil
                    ) {
                        guard input.finish(.save, current: m.visitTarget, writeDraft: m.flush) else { return }
                        focused = false
                        m.saveNote(input.target)
                        dismiss()
                    }
                    .accessibilityIdentifier("visit-note-save")
                    .accessibilityHint(layout.showsNoteInfo ? "" : VisitStrings.noteInfo)
                    if layout.showsNoteInfo { copy(VisitStrings.noteInfo, .muted, 15) }
                }
            }
            .padding(.horizontal, layout.compact ? 16 : 20)
            .padding(.vertical, layout.compact ? 12 : 20)
        }.scrollDismissesKeyboard(.interactively)
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                openingDraft = false
            }
            .onChange(of: focused) { _, active in
                if !active { openingDraft = false }
            }
            .task {
                await Task.yield()
                guard !Task.isCancelled, input.accepts(m.visitTarget) else { return }
                focused = true
                // A hardware keyboard may never send a did-show notification.
                guard openingDraft else { return }
                try? await Task.sleep(for: .seconds(1))
                if !Task.isCancelled { openingDraft = false }
            }
            .onDisappear(perform: keepDraft)
    }
}

private enum VisitSheet: Int, Identifiable {
    case note, actions
    var id: Int { rawValue }
}

struct VisitMenu: View {
    let m: FieldModel
    let target: VisitTools
    @State private var presented: VisitSheet?

    var body: some View {
        Button {
            m.go(.log, target.id, target.job)
        } label: {
            toolbarIcon("list.bullet")
        }.accessibilityLabel(Page.log.title)
        Button {
            presented = .note
        } label: {
            toolbarIcon("square.and.pencil")
        }.accessibilityLabel(VisitStrings.noteTitle)
        Button {
            presented = .actions
        } label: {
            toolbarIcon("ellipsis.circle")
        }.accessibilityLabel(VisitStrings.more)
            .sheet(item: $presented) { mode in
                VisitSheetContent(m: m, target: target, mode: mode)
                    .presentationDragIndicator(.visible)
            }
            .onChange(of: target) { _, _ in presented = nil }
    }
}

private struct VisitSheetContent: View {
    let m: FieldModel
    let target: VisitTools
    let mode: VisitSheet
    @Environment(\.dismiss) private var dismiss
    @State private var writing = false

    private func open(_ action: () -> Void) {
        dismiss()
        if m.visitTarget == target { action() }
    }

    var body: some View {
        if mode == .note || writing {
            VisitNoteSheet(m: m, target: target)
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        heading(VisitStrings.actions)
                        Button {
                            dismiss()
                        } label: {
                            toolbarIcon("xmark")
                        }.accessibilityLabel(VisitStrings.closeActions)
                    }
                    link(VisitStrings.addNote, "square.and.pencil") { writing = true }
                    link(Page.help.title, "envelope") { open { m.go(.help, target.id) } }
                    link(ReportStrings.followUp, "calendar") { open { m.visitDestination(.plan, target) } }
                    let repairs = m.workspace.repairLinks(m.currentWork)
                    link(repairs.title, "wrench") { open { m.visitDestination(.repair, target) } }
                    ForEach(repairs.earlier, id: \.self) { source in
                        link(JobStrings.earlierRepair, "doc.text") {
                            open { m.go(.repair, source.id, source.context, source.version) }
                        }
                    }
                    link(CommonStrings.refresh, "arrow.clockwise") { open { m.perform { try await m.refresh() } } }
                }.padding(20)
            }.presentationDetents([.height(430), .large])
        }
    }
}
