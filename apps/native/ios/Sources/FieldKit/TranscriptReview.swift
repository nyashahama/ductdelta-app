import Foundation

/// A transcription is a proposal. Keep both editors until a valid choice is saved.
struct TranscriptReview {
    private let fields: [String: String]
    private let current: IssueEntry
    private let words: String
    private let audio: String

    init(_ reported: String, _ fields: [String: String]) {
        self.fields = fields
        current = IssueEntry(reported, fields["symptom"])
        words = (fields["transcript"] ?? "").trimmed
        audio = (fields["pendingAudio"] ?? "").trimmed
    }

    var offersAppend: Bool { !current.symptom.isEmpty && current.symptom != words }
    private var combined: String { current.symptom + "\n" + words }
    var canUse: Bool { !audio.isEmpty && !words.isEmpty && words.unicodeScalars.count <= 4000 }
    var canAppend: Bool { offersAppend && canUse && combined.unicodeScalars.count <= 4000 }

    var replacePrompt: String? {
        guard canUse, offersAppend, current.changed else { return nil }
        return "Replace your observation with this transcription?\n\n" + visitSymptomPreview(words)
    }

    var warning: String? {
        if audio.isEmpty { return "Retry transcription to confirm the recording." }
        if words.isEmpty { return "Enter the words to use or discard the recording." }
        if words.unicodeScalars.count > 4000 { return "Shorten the transcription to 4,000 characters." }
        if offersAppend && !canAppend {
            return "Together these exceed 4,000 characters. Shorten either field to append the words."
        }
        return nil
    }

    func approve(append: Bool, confirmed: Bool = false) -> [String: String]? {
        guard append ? canAppend : canUse && (confirmed || replacePrompt == nil) else { return nil }
        var next = fields
        next["symptom"] = append ? combined : words
        next["issueAudio"] = audio
        next.removeValue(forKey: "pendingAudio")
        next.removeValue(forKey: "transcript")
        return next
    }
}

extension FieldModel {
    var transcriptReview: TranscriptReview { TranscriptReview(record.str("reported_fault"), fields) }
}
