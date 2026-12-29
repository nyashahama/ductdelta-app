import Foundation

func loginCode(_ input: String) -> String {
    String(input.filter { $0.isASCII && $0.isNumber }.prefix(6))
}

// A resend can fail while the previous code is still usable. Only a failed
// verification can reject those digits. The buttons show the live deadlines.
struct LoginFailure {
    let rejected: Bool
    let seconds: Int
    let message: String
    private static let requestLimit = SignInStrings.requestLimit
    private static let attemptLimit = SignInStrings.verificationLimit

    init(_ issue: ServiceError, verifying: Bool) {
        rejected = verifying && issue.status == 401
        if issue.status == 429 {
            seconds = issue.retryAfter > 0 ? issue.retryAfter : (verifying ? 1 : 30)
            message = verifying ? Self.attemptLimit : Self.requestLimit
        } else {
            seconds = 0
            message = rejected ? SignInStrings.newestCode : issue.message
        }
    }

    static func expired(_ message: String, resend: Int, verify: Int) -> Bool {
        (message == requestLimit && resend == 0) || (message == attemptLimit && verify == 0)
    }
}

// Keep the two deadlines independent, including while checking mail in
// another app. Nothing here (including an email address) is written to disk.
struct LoginLimits {
    private var until = [String: Int]()
    private func key(_ email: String, _ verifying: Bool) -> String {
        (verifying ? "verify/" : "request/") + email.trimmed.lowercased()
    }
    mutating func pause(_ email: String, verifying: Bool, seconds: Int, now: Int) {
        until = until.filter { $0.value > now }
        let id = key(email, verifying)
        until[id] = max(until[id] ?? 0, now + min(seconds, Int(Int32.max)))
    }
    func remaining(_ email: String, verifying: Bool, now: Int) -> Int {
        max(0, (until[key(email, verifying)] ?? 0) - now)
    }
}

// Automatic submission still leaves an explicit retry after a lost reply.
struct CodeLayout {
    let typing: Bool
    let compact: Bool
    let digits: Int
    let wait: Int
    var showWelcome: Bool { !typing || !compact }
    var showVerify: Bool { !typing || digits == 6 || wait > 0 }
    var expiry: String { typing && compact ? SignInStrings.expires : SignInStrings.instructionsLong }
    func feedback(_ message: String) -> String {
        guard typing && compact else { return message }
        switch message {
        case SignInStrings.newestCode: return SignInStrings.latestCode
        case SignInStrings.invalidEmail: return SignInStrings.invalid
        case CommonStrings.connection: return SignInStrings.offline
        default: return message
        }
    }
}
