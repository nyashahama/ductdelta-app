import SwiftUI

extension FieldScreen {
    @ViewBuilder func updateGate() -> some View {
        let id = Bundle.main.object(forInfoDictionaryKey: "DuctDeltaAppStoreID") as? String ?? ""
        let store = appStoreURL(id, bundle: Bundle.main.bundleIdentifier)
        heading(UpdateStrings.title)
        copy(
            UpdateStrings.instructions
        )
        if m.signedIn {
            if let work = workspace.updateWork {
                copy(work.description, .ink, 17, true)
                let saved = work.savedAt(m.zone)
                if !saved.isEmpty { copy(UpdateStrings.lastSave(saved), .muted, 15) }
            } else {
                warning(UpdateStrings.checkFailed)
            }
        }
        if let store {
            action(UpdateStrings.appStore) {
                openURL(store) { accepted in
                    if !accepted {
                        m.error =
                            UpdateStrings.appStoreFailed
                    }
                }
            }
        } else {
            copy(UpdateStrings.askAdmin)
        }
        if m.signedIn {
            action(UpdateStrings.retry, primary: store == nil, enabled: !m.busy) { m.resume() }
        }
    }
}
