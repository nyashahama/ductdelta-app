enum UpdateStrings {
    static let title = "Update DuctDelta"
    static let instructions =
        "Install the latest version to continue. Uninstalling the app or clearing its data deletes unsent work."
    static let checkFailed = "Couldn’t check saved work. Keep this app installed."
    static let appStore = "Open App Store"
    static let appStoreFailed =
        "Couldn’t open the App Store. Ask your company administrator for the latest version."
    static let askAdmin = "Ask your company administrator for the latest version."
    static let retry = "Check access again"

    static func lastSave(_ time: String) -> String {
        "Latest recorded save · \(time)"
    }
}
