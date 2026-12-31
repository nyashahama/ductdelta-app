import SwiftUI

// Diagnostic only. Compare restoration in three layouts without touching
// the draft or copying it to a different visit.
@available(iOS 18.0, *)
private struct AnchoredEditor: View {
    @Binding var text: String
    @State private var selection: TextSelection?
    let height: CGFloat

    var body: some View {
        TextEditor(text: $text, selection: $selection)
            .scrollContentBackground(.hidden)
            .frame(height: height)
            .accessibilityLabel(VisitStrings.observation)
            .onAppear {
                selection = TextSelection(insertionPoint: text.endIndex)
            }
    }
}

/// Both entry points edit the same visit draft. Focus belongs only to this sheet.
private struct VisitNoteSheet: View {
    let m: FieldModel
    @State private var editor: VisitNoteEditor
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool
    @ScaledMetric(relativeTo: .body) private var line: CGFloat = 23
    @State private var opening = true

    init(m: FieldModel, target: VisitTools) {
        self.m = m
        _editor = State(initialValue: VisitNoteEditor(target))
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
                Group {
                    if #available(iOS 18.0, *),
                        ProcessInfo.processInfo.arguments.contains("-DDSelection")
                    {
                        AnchoredEditor(text: text, height: line * CGFloat(layout.lines.upperBound))
                    } else {
                        let anchor = ProcessInfo.processInfo.arguments.contains("-DDBottom")
                        let small = ProcessInfo.processInfo.arguments.contains("-DDCompact")
                        TextField(
                            VisitStrings.observation, text: text,
                            prompt: Text(VisitStrings.noteHint).foregroundColor(.muted),
                            axis: .vertical
                        )
                        .lineLimit(small && opening ? 1...1 : layout.lines)
                        .defaultScrollAnchor(anchor ? .bottom : nil)
                        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                            opening = false
                        }
                    }
                }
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
            .task {
                await Task.yield()
                if !Task.isCancelled, input.accepts(m.visitTarget) { focused = true }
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
