func editorLines(_ lines: Int, _ viewport: Double, _ line: Double, _ warning: Double, labelHeight: Double = 0)
    -> Int
{
    if lines == 1 { return 1 }
    if viewport <= 0 { return 8 }
    // Keep at least one line for the label until its actual height is
    // known. Allow 14 pt on both sides of the text and 6 pt between rows.
    let available = viewport - max(line, labelHeight) - 34 - (warning > 0 ? warning + 6 : 0)
    return min(8, max(1, Int(available / max(1, line))))
}

// Coordinates in the visible form, above the keyboard and fixed actions.
// A group taller than the available space still scrolls freely by hand.
func clippedEditor(top: Double, height: Double, viewport: Double) -> Bool {
    guard height > 0, height <= viewport else { return false }
    // Protect the last line from the divider when centering leaves
    // eight points on either side. Keep a near-full-height group usable.
    let clearance = viewport - height >= 16 ? 8.0 : 0.0
    return top < 0 || top + height > viewport - clearance
}

// Only a field that fits as a whole can be brought into view.
// The keyboard may finish moving the caret after the focus scroll.
struct EditorScroll {
    // Bounded checks at 160, 480 and 980 ms, even when the keyboard
    // restores the same caret offset between layout samples.
    static let settleDelays: [Duration] = [.milliseconds(160), .milliseconds(320), .milliseconds(500)]

    struct Adjustment: Equatable, Sendable {
        let field: String
        // A later keyboard movement can obscure a different part of the
        // same group. Ignore subpoint motion while it settles.
        private let distance: Double

        init?(_ field: String, top: Double, height: Double, viewport: Double) {
            guard clippedEditor(top: top, height: height, viewport: viewport) else { return nil }
            self.field = field
            distance = (top + (height - viewport) / 2).rounded()
        }
    }

    var movedByHand = false
    private var measured: Adjustment?

    mutating func measure(_ value: Adjustment?, for field: String, focus: String?) {
        // A field that just lost focus can report its final layout after
        // its replacement has already asked to be shown.
        if field == focus {
            measured = movedByHand ? nil : value
        } else if measured?.field == field {
            measured = nil
        }
    }

    func adjustment(for focus: String?) -> Adjustment? {
        guard !movedByHand, measured?.field == focus else { return nil }
        return measured
    }
}
