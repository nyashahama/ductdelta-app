import SwiftUI
import UIKit

/// Let UIKit manage selection, marked text and scrolling while the sheet resizes.
/// A SwiftUI vertical TextField can keep the caret offscreen when its line limit
/// drops during presentation, even though typing still appends to the draft.
struct VisitNoteInput: UIViewRepresentable {
    @Binding var text: String
    @Binding var focused: Bool
    let lines: ClosedRange<Int>
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 17

    init(text: Binding<String>, focused: Binding<Bool>, lines: ClosedRange<Int>) {
        _text = text
        _focused = focused
        self.lines = lines
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> Editor {
        let view = Editor()
        view.backgroundColor = .clear
        view.textColor = UIColor(Color.ink)
        view.tintColor = UIColor(Color.cobalt)
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.contentInsetAdjustmentBehavior = .never
        view.keyboardDismissMode = .interactive
        view.accessibilityLabel = VisitStrings.observation
        view.accessibilityIdentifier = "visit-note-input"
        view.delegate = context.coordinator
        return view
    }

    func updateUIView(_ view: Editor, context: Context) {
        context.coordinator.input = self
        if view.font?.pointSize != size || view.font?.fontName != "Geist-Regular" {
            view.font = UIFont(name: "Geist-Regular", size: size) ?? UIFont.systemFont(ofSize: size)
        }
        if view.text != text && view.markedTextRange == nil { view.text = text }
        view.requestInitialFocus(focused)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: Editor, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite, width > 0, let font = uiView.font else { return nil }
        let content = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let first = ceil(font.lineHeight * CGFloat(lines.lowerBound))
        let last = ceil(font.lineHeight * CGFloat(lines.upperBound))
        return CGSize(width: width, height: min(last, max(first, content.height)))
    }

    static func dismantleUIView(_ view: Editor, coordinator: Coordinator) {
        view.delegate = nil
        view.requestInitialFocus(false)
    }

    @MainActor final class Coordinator: NSObject, UITextViewDelegate {
        var input: VisitNoteInput
        init(_ input: VisitNoteInput) { self.input = input }

        func textViewDidChange(_ textView: UITextView) { input.text = textView.text }
        func textViewDidBeginEditing(_ textView: UITextView) {
            if !input.focused { input.focused = true }
        }
        func textViewDidEndEditing(_ textView: UITextView) {
            if input.focused { input.focused = false }
        }
    }

    final class Editor: UITextView {
        private var wantsFocus = false
        private var opening = true
        private var viewport: CGSize = .zero

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { requestInitialFocus(wantsFocus) }
        }

        // Focus changes can resize the sheet and invoke the delegate. Keep them
        // outside SwiftUI's update pass. After opening, UIKit owns focus and
        // the sheet only reflects the delegate's state, even during dismissal.
        func requestInitialFocus(_ active: Bool) {
            guard opening else { return }
            wantsFocus = active
            guard active, window != nil else { return }
            Task { @MainActor [weak self] in self?.openEditor() }
        }

        private func openEditor() {
            guard opening, wantsFocus, window != nil else { return }
            guard !isFirstResponder else {
                opening = false
                return
            }
            guard becomeFirstResponder() else { return }
            opening = false
            selectedTextRange = textRange(from: endOfDocument, to: endOfDocument)
            viewport = .zero
            setNeedsLayout()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            guard isFirstResponder, !bounds.isEmpty, bounds.size != viewport else { return }
            viewport = bounds.size
            // Resizing should reveal the current insertion line. A scroll, tap
            // or range selection must never send the technician back to the end.
            guard !isTracking, !isDecelerating, let range = selectedTextRange, range.isEmpty else { return }
            let caret = caretRect(for: range.end)
            if !bounds.contains(caret) { scrollRectToVisible(caret, animated: false) }
        }
    }
}
