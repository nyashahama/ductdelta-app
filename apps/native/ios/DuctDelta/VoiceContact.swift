import SwiftUI
import UIKit

/// Keep the scroll view's pan, the tap and the hold in the same gesture
/// system. A pan can win before the hold starts, with no button action
/// left to fire when the finger lifts.
struct VoiceContact: UIViewRepresentable {
    @Binding var isPressed: Bool
    let tap: () -> Void
    let hold: () -> UUID?
    let finish: (UUID, TakeEnd) -> Void

    func makeUIView(context: Context) -> Surface {
        let view = Surface()
        view.isOpaque = false
        let press = UILongPressGestureRecognizer(target: view, action: #selector(Surface.pressed))
        press.minimumPressDuration = 0.42
        press.allowableMovement = 12
        let tap = UITapGestureRecognizer(target: view, action: #selector(Surface.tapped))
        tap.require(toFail: press)
        view.addGestureRecognizer(press)
        view.addGestureRecognizer(tap)
        return view
    }

    func updateUIView(_ view: Surface, context: Context) {
        view.contact = self
        view.isUserInteractionEnabled = context.environment.isEnabled
    }

    final class Surface: UIView {
        var contact: VoiceContact?
        private var held: UUID?

        @objc func tapped() {
            contact?.tap()
        }

        @objc func pressed(_ press: UILongPressGestureRecognizer) {
            let inside = bounds.contains(press.location(in: self))
            switch press.state {
            case .began:
                if inside { held = contact?.hold() }
            case .changed where inside:
                break
            case .changed, .ended, .cancelled, .failed:
                guard let id = held else { return }
                // Sliding out is final, even if the finger comes back.
                held = nil
                contact?.finish(id, press.state == .ended && inside ? .release : .cancel)
            default:
                break
            }
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
            contact?.isPressed = true
        }

        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
            contact?.isPressed = false
        }

        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
            contact?.isPressed = false
        }
    }
}
