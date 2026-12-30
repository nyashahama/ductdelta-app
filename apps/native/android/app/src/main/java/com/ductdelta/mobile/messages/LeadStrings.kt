package com.ductdelta.mobile

object LeadStrings {
    const val sent = "Sent"
    const val cancelled = "Cancelled"
    const val ended = "Visit ended without a reply."
    const val unavailable = "This person is unavailable. Cancel the request to choose another lead."
    const val waitingAck = "Waiting for acknowledgement."
    const val waitingReply = "Waiting for a reply."
    const val saveDraft = "Save your draft before sending."
    const val reconnect = "Reconnect to check your inbox."
    const val empty = "No waiting questions."
    const val oldestFirst = "Oldest first. Open a question to review it before acknowledging."
    const val newQuestion = "New"
    const val acknowledged = "Acknowledged"
    const val more = "More questions"
    const val requiredRecipient = "a recipient"
    const val savedReplies = "Saved replies"
    const val emptyReplies = "No replies saved on this phone."
    const val staleReplies = "These replies may be out of date."
    const val cancel = "Cancel request"
    const val unconfirmedCancellation =
        "Couldn’t verify the cancellation. Refresh to check the request."
    const val cancelledNotice = "Request cancelled."
    const val urgent =
        "This goes to an in-app inbox. For urgent help, use your company’s direct contact procedure."
    const val closed = "This visit has ended. New questions are closed."
    const val earlier = "Earlier requests"
    const val draftQuestion = "Draft a question"
    const val reconnectToSend =
        "Reconnect to see pending questions and choose a lead. Your draft won’t send automatically."
    const val chooseLead = "Choose a lead"
    const val noLead = "No available lead. Contact your office."
    const val sharedData = "Your lead can see synced readings, notes and photos from this visit."
    const val unavailableRecipient = "Your recipient is unavailable. Choose another lead."
    const val question = "Question"
    const val questionHint = "What did you check and what’s unclear?"
    const val questionLength = "Use up to 1,000 characters for your question."
    const val sendQuestion = "Send question"
    const val reviewQuestion = "Review the question and recipient before sending."
    const val unconfirmedQuestion =
        "Couldn’t confirm your question was sent. Refresh to check before trying again."
    const val missingRequest = "This request is unavailable."
    const val reconnectToReply = "Reconnect to check this question before replying."
    const val reviewEvidence = "Review synced readings, notes and photos."
    const val acknowledge = "Acknowledge"
    const val unconfirmedAck = "Couldn’t verify acknowledgement. Refresh to check the request."
    const val reply = "Reply"
    const val replyHint = "Describe the next safe step."
    const val replyLength = "Use up to 2,000 characters for your reply."
    const val sendReply = "Send reply"
    const val requiredReply = "a reply"
    const val unconfirmedReply =
        "Couldn’t confirm your reply was sent. Refresh to check before trying again."
    const val delivered = "Delivery confirmed"
    const val checkVisit = "Check the assignment, unit and visit before asking a lead."

    fun cancelQuestion(name: String) =
        "Remove this question from $name’s inbox? The visit keeps a record."

    fun acknowledgedAt(time: String) = "Acknowledged · $time"

    fun replyFrom(name: String, time: String) = "Reply from $name · $time"

    fun sendTo(name: String) = "Send to $name"

    fun questionSent(name: String) = "Question sent to $name"

    fun replyTo(name: String) =
        "Reply to $name in DuctDelta. Your reply stays separate from the service report."

    fun replySent(name: String) = "Reply sent to $name"
}
