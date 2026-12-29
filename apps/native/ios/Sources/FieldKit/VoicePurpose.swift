/// The microphone has the same gesture in three places, with different outcomes.
enum VoicePurpose {
    case symptom, answer, note

    var name: String {
        switch self {
        case .symptom: return VoiceStrings.symptom
        case .answer: return VoiceStrings.answerLabel
        case .note: return VoiceStrings.noteLabel
        }
    }
    private var verb: String {
        switch self {
        case .symptom: return VoiceStrings.transcribeVerb
        case .answer: return VoiceStrings.sendVerb
        case .note: return VoiceStrings.saveVerb
        }
    }
    var commit: String {
        switch self {
        case .symptom: return VoiceStrings.transcribe
        case .answer: return VoiceStrings.send
        case .note: return VoiceStrings.save
        }
    }
    var hint: String {
        VoiceStrings.hint(verb)
    }
    func recording(held: Bool) -> String {
        held ? VoiceStrings.release(verb) : VoiceStrings.stop(verb)
    }
}
