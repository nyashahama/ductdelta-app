/// The microphone has the same gesture in three places, with different outcomes.
enum VoicePurpose {
    case symptom, answer, note

    var name: String {
        switch self {
        case .symptom: return "symptom"
        case .answer: return "voice answer"
        case .note: return "voice note"
        }
    }
    private var verb: String {
        switch self {
        case .symptom: return "transcribe"
        case .answer: return "send"
        case .note: return "save"
        }
    }
    var commit: String {
        switch self {
        case .symptom: return "Transcribe recording"
        case .answer: return "Send recording"
        case .note: return "Save voice note"
        }
    }
    var hint: String {
        "Tap to record hands-free. When holding, release to \(verb) or slide away to cancel."
    }
    func recording(held: Bool) -> String {
        (held ? "Release to " : "Stop and ") + verb
    }
}
