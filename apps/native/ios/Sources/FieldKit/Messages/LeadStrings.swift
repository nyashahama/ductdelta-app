enum LeadStrings {
    static let sent = "Sent"
    static let cancelled = "Cancelled"
    static let ended = "Visit ended without a reply."
    static let unavailable = "This person is unavailable. Cancel the request to choose another lead."
    static let waitingAck = "Waiting for acknowledgement."
    static let waitingReply = "Waiting for a reply."
    static let saveDraft = "Save your draft before sending."
    static let reconnect = "Reconnect to check your inbox."
    static let empty = "No waiting questions."
    static let oldestFirst = "Oldest first. Open a question to review it before acknowledging."
    static let newQuestion = "New"
    static let acknowledged = "Acknowledged"
    static let more = "More questions"
    static let savedReplies = "Saved replies"
    static let emptyReplies = "No replies saved on this phone."
    static let staleReplies = "These replies may be out of date."
    static let cancel = "Cancel request"
    static let unconfirmedCancellation = "Couldn’t verify the cancellation. Refresh to check the request."
    static let cancelledNotice = "Request cancelled."
    static let urgent =
        "This goes to an in-app inbox. For urgent help, use your company’s direct contact procedure."
    static let closed = "This visit has ended. New questions are closed."
    static let earlier = "Earlier requests"
    static let draftQuestion = "Draft a question"
    static let reconnectToSend =
        "Reconnect to see pending questions and choose a lead. Your draft won’t send automatically."
    static let chooseLead = "Choose a lead"
    static let noLead = "No available lead. Contact your office."
    static let sharedData = "Your lead can see synced readings, notes and photos from this visit."
    static let unavailableRecipient = "Your recipient is unavailable. Choose another lead."
    static let question = "Question"
    static let questionHint = "What did you check and what’s unclear?"
    static let questionLength = "Use up to 1,000 characters for your question."
    static let sendQuestion = "Send question"
    static let reviewQuestion = "Review the question and recipient before sending."
    static let unconfirmedQuestion =
        "Couldn’t confirm your question was sent. Refresh to check before trying again."
    static let missingRequest = "This request is unavailable."
    static let reconnectToReply = "Reconnect to check this question before replying."
    static let reviewEvidence = "Review synced readings, notes and photos."
    static let acknowledge = "Acknowledge"
    static let unconfirmedAck = "Couldn’t verify acknowledgement. Refresh to check the request."
    static let reply = "Reply"
    static let replyHint = "Describe the next safe step."
    static let replyLength = "Use up to 2,000 characters for your reply."
    static let sendReply = "Send reply"
    static let requiredReply = "a reply"
    static let unconfirmedReply =
        "Couldn’t confirm your reply was sent. Refresh to check before trying again."
    static let delivered = "Delivery confirmed"
    static let checkVisit = "Check the assignment, unit and visit before asking a lead."

    static func cancelQuestion(_ name: String) -> String {
        "Remove this question from \(name)’s inbox? The visit keeps a record."
    }

    static func acknowledgedAt(_ time: String) -> String {
        "Acknowledged · \(time)"
    }

    static func replyFrom(_ name: String, _ time: String) -> String {
        "Reply from \(name) · \(time)"
    }

    static func sendTo(_ name: String) -> String {
        "Send to \(name)"
    }

    static func questionSent(_ name: String) -> String {
        "Question sent to \(name)"
    }

    static func replyTo(_ name: String) -> String {
        "Reply to \(name) in DuctDelta. Your reply stays separate from the service report."
    }

    static func replySent(_ name: String) -> String {
        "Reply sent to \(name)"
    }
}
