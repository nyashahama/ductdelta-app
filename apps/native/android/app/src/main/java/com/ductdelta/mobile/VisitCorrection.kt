package com.ductdelta.mobile

// The displayed result owns the draft. Repeated edits still point at the
// original observation, whose provisional offline sequence must never be sent.
data class VisitCorrection(
    val id:String,val original:String,val seq:Int,val card:Int,val text:String,val unit:String,val value:Double?
) {
    override fun toString() = "VisitCorrection"
    val field get() = "correct-$id"

    // Sync may replace a provisional sequence without changing the result.
    fun matches(edit:VisitCorrection) =
        id == edit.id && original == edit.original && card == edit.card && (edit.seq == 0 || seq == edit.seq) &&
            unit == edit.unit && value == edit.value && (value != null || text == edit.text)

    fun payload(fields:Map<String,String>,specs:Map<String,UnitSpec>):Record? {
        val input = fields[field].orEmpty().trim()
        val replacement = obj("v" to 1,"for_card_seq" to card)
        if (value != null) {
            val spec = specs[unit] ?: return null
            val number = spec.parse(input) ?: return null
            if (number == value) return null
            replacement.put("quantity",obj("unit" to unit,"value" to number))
            replacement.put("confirmed_out_of_range",number !in spec.normal)
        } else {
            if (input.isEmpty() || input.codePointCount(0,input.length) > 4000 || '\u0000' in input ||
                singleLine(input) == singleLine(text)) return null
            replacement.put("text",input)
        }
        val payload = obj("expected_result_id" to id,"replacement" to replacement)
        return if (seq > 0) payload.put("corrects_seq",seq) else payload.put("corrects_event_id",original)
    }
}

fun latestResult(events:List<Record>):VisitCorrection? {
    val index = events.indexOfLast { it.str("kind") in listOf("reading","answer","skip") }
    if (index < 0) return null
    val original = events[index]
    val card = original.obj("payload").int("for_card_seq")
    if (original.str("kind") == "skip" || original.id.isBlank() || card <= 0 || original.int("seq") <= card) return null
    val seq = if (original.flag("pending")) 0 else original.int("seq")
    var result = original
    var content = original.obj("payload")
    for (edit in events.subList(index+1,events.size)) {
        if (edit.str("kind") != "correction") continue
        val p = edit.obj("payload")
        val targetsOriginal = if (p.has("corrects_event_id")) p.str("corrects_event_id") == original.id && !p.has("corrects_seq")
            else seq > 0 && p.int("corrects_seq") == seq
        if (edit.id.isBlank() || edit.id == result.id || !targetsOriginal ||
            p.has("expected_result_id") && p.str("expected_result_id") != result.id) return null
        result = edit
        content = p.obj("replacement")
        if (content.int("for_card_seq") != card) return null
    }
    val quantity = content.obj("quantity")
    val unit = quantity.str("unit")
    val number = quantity.opt("value") as? Number
    val text = if (original.str("kind") == "reading") {
        if (unit.isBlank() || number == null || !number.toDouble().isFinite()) return null
        number.toString().removeSuffix(".0")
    } else {
        if (content.has("quantity")) return null
        content.str("text").ifEmpty { content.str("choice") }.takeIf { it.isNotBlank() } ?: return null
    }
    return VisitCorrection(result.id,original.id,seq,card,text,unit,number?.toDouble())
}

fun Workspace.queueCorrection(route:Route,job:Record,edit:VisitCorrection,fields:Map<String,String>,specs:Map<String,UnitSpec>):Record? {
    val current = currentDecision(route,job)
    if (queue.any { it.str("resource_id") == route.id && it.has("error") }) return null
    val latest = latestResult(current.visit.rows("events")) ?: return null
    if (!latest.matches(edit)) return null
    val payload = latest.payload(fields,specs) ?: return null
    val row = event(route.id,"correction",payload)
    val keep = remainingVisitFields(fields,row)
    enqueue(listOf(row),route.draft,if (keep.isEmpty()) null else Record(keep))
    return row
}

fun FieldModel.closeCorrection():Boolean {
    if (route.page != Page.VISIT || editingResult == null) return false
    focusRequest = ""
    editingResult = null
    return true
}

fun FieldModel.saveCorrection(edit:VisitCorrection) {
    val screen = route
    val generation = workspace.epoch
    perform {
        if (route != screen || generation != workspace.epoch || editingResult != edit ||
            latestResult(workspace.displayVisit(record).rows("events"))?.matches(edit) != true) return@perform
        val row = workspace.queueCorrection(screen,currentWork,edit,fields,specs)
        if (row == null) {
            record = workspace.cached(screen.path)
            error = "Couldn’t save this correction. Review the visit and your unsent edit."
            return@perform
        }
        editingResult = null
        clearForm()
        finishSave(listOf(row),screen)
    }
}
