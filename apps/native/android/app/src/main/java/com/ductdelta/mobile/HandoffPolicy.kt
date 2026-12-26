package com.ductdelta.mobile

import org.json.JSONArray

fun helpVisit(path:String):String? {
    val parts = path.trim('/').split('/')
    return if (parts.size == 3 && parts.first() == "sessions" && parts.last() == "help") parts[1] else null
}

fun cacheAllowed(path: String): Boolean {
    val route = path.substringBefore('?')
    return !route.startsWith("/library/") && route != "/help" && !route.startsWith("/help/") && route != "/auth/sessions" && !route.endsWith("/follow-up")
}

fun helpCopy(data:Record,visit:String,user:String):Record {
    val answers = data.rows("requests").filter {
        it.id.isNotEmpty() && it.str("session_id") == visit && it.str("requested_by") == user &&
            it.str("status") == "answered" && it.str("reply").isNotBlank()
    }
    return obj("saved" to true,"requests" to JSONArray(answers))
}

fun sentQuestion(row: Record,id:String,session:String,user:String,recipient:String,text:String):Boolean =
    id.isNotEmpty() && row.id == id && row.str("session_id") == session && row.str("requested_by") == user &&
        row.str("recipient_id") == recipient && row.str("question") == text && text.isNotEmpty()

fun sentReply(row:Record,id:String,recipient:String,text:String):Boolean =
    id.isNotEmpty() && row.id == id && row.str("recipient_id") == recipient && row.str("status") == "answered" &&
        text.isNotEmpty() && row.str("reply") == text

val FieldModel.waitingForReply get() = route.page == Page.HELP && !busy && !workspace.offline && record.rows("requests").any {
    it.str("status") in listOf("sent","acknowledged")
}

// A successful read can recover a lost POST. A competing edit remains a draft.
fun FieldModel.reconcileMessages(data:Record) {
    if (data.flag("saved")) return
    val matches = if (route.page == Page.HELP) data.rows("requests").any {
        sentQuestion(it,field("_key"),route.id,user.id,field("recipient"),field("question"))
    } else sentReply(data,route.id,user.id,field("reply"))
    if (matches) {
        workspace.saveDraft(route.draft,null)
        clearForm()
        notice = "Delivery confirmed"
    }
}
