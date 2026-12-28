enum DevicesStrings {
    static let confirm = "Sign it out"
    static let signOutQuestion = "Sign this device out?"
    static let signOutInfo = "They’ll need a new code to sign in. You’ll stay signed in here."
    static let reconnect = "Reconnect to sign this device out."
    static let keepSignedIn = "Keep signed in"
    static let thisDevice = "This device"
    static let others = "Other devices"
    static let select = "Select a device to review and sign it out."
    static let onlyDevice = "You’re only signed in on this phone."
    static let unverified = "Couldn’t verify the device list."
    static let androidPhone = "Android phone"
    static let tablet = "iPad"
    static let iphone = "iPhone"
    static let phone = "Phone"
    static let edge = "Edge"
    static let firefox = "Firefox"
    static let chrome = "Chrome"
    static let safari = "Safari"
    static let browser = "Web browser"
    static let android = "Android"
    static let windows = "Windows"
    static let mac = "Mac"
    static let linux = "Linux"
    static let refreshBeforeRetry = "Refresh signed-in devices before trying again."
    static let unconfirmed = "Couldn’t confirm sign-out. Refresh signed-in devices."
    static let refresh = "Refresh signed-in devices to continue."
    static let rateLimited = "Too many requests. Review this device before trying again."
    static let listChanged = "The device list changed. Review it before signing out a device."

    static func browserOn(_ browser: String, _ system: String) -> String {
        "\(browser) on \(system)"
    }

    static func signedIn(_ time: String) -> String {
        "Signed in \(time)"
    }

    static func lastActive(_ time: String) -> String {
        "Last active \(time)"
    }

    static func signedOut(_ name: String) -> String {
        "\(name) signed out."
    }
}
