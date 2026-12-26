import Foundation

func loginCode(_ input:String) -> String {
    String(input.filter { $0.isASCII && $0.isNumber }.prefix(6))
}

// Keep the two deadlines independent, including while checking mail in
// another app. Nothing here (including an email address) is written to disk.
struct LoginLimits {
    private var until = [String:Int]()
    private func key(_ email:String,_ verifying:Bool) -> String {
        (verifying ? "verify/" : "request/") + email.trimmed.lowercased()
    }
    mutating func pause(_ email:String,verifying:Bool,seconds:Int,now:Int) {
        until = until.filter { $0.value > now }
        let id = key(email,verifying)
        until[id] = max(until[id] ?? 0,now + min(seconds,Int(Int32.max)))
    }
    func remaining(_ email:String,verifying:Bool,now:Int) -> Int {
        max(0,(until[key(email,verifying)] ?? 0) - now)
    }
}
