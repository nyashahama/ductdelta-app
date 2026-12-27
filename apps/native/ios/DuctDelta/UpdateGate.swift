import SwiftUI

extension FieldScreen {
    @ViewBuilder func updateGate() -> some View {
        let id = Bundle.main.object(forInfoDictionaryKey: "DuctDeltaAppStoreID") as? String ?? ""
        let store = appStoreURL(id, bundle: Bundle.main.bundleIdentifier)
        heading("Update DuctDelta")
        copy(
            "Install the latest version to continue. Uninstalling the app or clearing its data deletes unsent work."
        )
        if m.signedIn {
            if let work = workspace.updateWork {
                copy(work.description, .ink, 17, true)
                let saved = work.savedAt(m.zone)
                if !saved.isEmpty { copy("Latest recorded save · " + saved, .muted, 15) }
            } else {
                warning("Couldn’t check saved work. Keep this app installed.")
            }
        }
        if let store {
            action("Open App Store") {
                openURL(store) { accepted in
                    if !accepted {
                        m.error =
                            "Couldn’t open the App Store. Ask your company administrator for the latest version."
                    }
                }
            }
        } else {
            copy("Ask your company administrator for the latest version.")
        }
        if m.signedIn {
            action("Check access again", primary: store == nil, enabled: !m.busy) { m.resume() }
        }
    }
}
