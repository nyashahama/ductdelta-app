enum VoiceStrings {
    static let symptom = "symptom"
    static let transcribeVerb = "transcribe"
    static let sendVerb = "send"
    static let saveVerb = "save"
    static let answer = "Voice answer"
    static let note = "Voice note"
    static let retry = "Retry transcription to confirm the recording."
    static let missingText = "Enter the words to use or discard the recording."
    static let limit = "Shorten the transcription to 4,000 characters."
    static let combinedLimit = "Together these exceed 4,000 characters. Shorten either field to append the words."
    static let preparing = "Preparing microphone…"
    static let discard = "Discard recording"
    static let denied = "Microphone access is off. You can type instead."
    static let settings = "Open Settings"
    static let continueWithout = "Continue without voice"
    static let cancel = "Cancel recording"
    static let unavailable = "Recording unavailable."
    static let noMicrophone = "Microphone unavailable. You can type instead."
    static let interrupted = "Recording interrupted. No audio was sent. Try again or type instead."
    static let changed = "Recording wasn’t saved. Check the visit and record again."
    static let tooShort = "Recording too short or interrupted. Try again or type instead."
    static let answerLabel = "voice answer"
    static let noteLabel = "voice note"
    static let transcribe = "Transcribe recording"
    static let send = "Send recording"
    static let save = "Save voice note"

    static func record(_ subject: String) -> String {
        "Record \(subject)"
    }

    static func ready(_ subject: String) -> String {
        "Recording limit reached. Your \(subject) is ready."
    }

    static func recording(_ subject: String, _ elapsed: Int, _ action: String) -> String {
        "Recording \(subject) · \(elapsed) of 59 seconds. \(action)."
    }

    static func release(_ action: String) -> String {
        "Release to \(action)"
    }

    static func stop(_ action: String) -> String {
        "Stop and \(action)"
    }

    static func hint(_ action: String) -> String {
        "Tap to record hands-free. When holding, release to \(action) or slide away to cancel."
    }

    static func underSecond(_ label: String) -> String {
        "\(label) · Under 1 s"
    }

    static func replace(_ text: String) -> String {
        "Replace your observation with this transcription?\n\n\(text)"
    }
}
