import Foundation

// The displayed result owns the draft. Repeated edits still point at the
// original observation, whose provisional offline sequence must never be sent.
struct VisitCorrection:Equatable {
    let id:String, original:String, seq:Int, card:Int, text:String, unit:String, value:Double?
    var field:String { "correct-" + id }

    // Sync may replace a provisional sequence without changing the result.
    func matches(_ edit:VisitCorrection) -> Bool {
        id == edit.id && original == edit.original && card == edit.card && (edit.seq == 0 || seq == edit.seq) &&
            unit == edit.unit && value == edit.value && (value != nil || text == edit.text)
    }

    func payload(_ fields:[String:String],_ specs:[String:UnitSpec]) -> Record? {
        let input = fields[field]?.trimmed ?? ""
        var replacement:Record = ["v":1,"for_card_seq":card]
        if let value {
            guard let spec = specs[unit],let number = spec.parse(input),number != value else { return nil }
            replacement["quantity"] = ["unit":unit,"value":number] as Record
            replacement["confirmed_out_of_range"] = spec.unusual(number)
        } else {
            guard !input.isEmpty,input.unicodeScalars.count <= 4000,!input.utf8.contains(0),
                  singleLine(input) != singleLine(text) else { return nil }
            replacement["text"] = input
        }
        var payload:Record = ["expected_result_id":id,"replacement":replacement]
        if seq > 0 { payload["corrects_seq"] = seq }
        else { payload["corrects_event_id"] = original }
        return payload
    }
}

func latestResult(_ events:[Record]) -> VisitCorrection? {
    guard let index = events.lastIndex(where:{ ["reading","answer","skip"].contains($0.str("kind")) }) else { return nil }
    let original = events[index], card = original.obj("payload").int("for_card_seq")
    guard original.str("kind") != "skip",!original.id.trimmed.isEmpty,card > 0,original.int("seq") > card else { return nil }
    let seq = original.flag("pending") ? 0 : original.int("seq")
    var result = original, content = original.obj("payload")
    for edit in events.dropFirst(index+1) where edit.str("kind") == "correction" {
        let p = edit.obj("payload")
        let targetsOriginal = p["corrects_event_id"] != nil ?
            p.str("corrects_event_id") == original.id && p["corrects_seq"] == nil : seq > 0 && p.int("corrects_seq") == seq
        guard !edit.id.trimmed.isEmpty,edit.id != result.id,targetsOriginal,
              p["expected_result_id"] == nil || p.str("expected_result_id") == result.id else { return nil }
        result = edit
        content = p.obj("replacement")
        guard content.int("for_card_seq") == card else { return nil }
    }
    let quantity = content.obj("quantity"), unit = quantity.str("unit"), number = quantity.number("value")
    let text:String
    if original.str("kind") == "reading" {
        guard !unit.isEmpty,let number,number.doubleValue.isFinite else { return nil }
        text = number.stringValue
    } else {
        text = content.str("text").fallback(content.str("choice"))
        guard content["quantity"] == nil,!text.trimmed.isEmpty else { return nil }
    }
    return VisitCorrection(id:result.id,original:original.id,seq:seq,card:card,text:text,unit:unit,value:number?.doubleValue)
}

extension Workspace {
    func queueCorrection(_ route:Route,_ job:Record,_ edit:VisitCorrection,_ fields:[String:String],
                         _ specs:[String:UnitSpec]) throws -> Record? {
        let current = try currentDecision(route,job)
        guard !queue.contains(where:{ $0.str("resource_id") == route.id && $0["error"] != nil }),
              let latest = latestResult(current.visit.rows("events")),latest.matches(edit),
              let payload = latest.payload(fields,specs) else { return nil }
        let row = event(route.id,"correction",payload)
        let keep = remainingVisitFields(fields,row)
        try enqueue([row],draft:route.draft,retaining:keep.isEmpty ? nil : keep)
        return row
    }
}

extension FieldModel {
    @discardableResult func closeCorrection() -> Bool {
        guard route.page == .visit,editingResult != nil else { return false }
        focusRequest = ""
        editingResult = nil
        return true
    }

    func saveCorrection(_ edit:VisitCorrection) {
        let screen = route, generation = workspace.epoch
        perform { [self] in
            guard route == screen,generation == workspace.epoch,editingResult == edit,
                  latestResult(workspace.displayVisit(record).rows("events"))?.matches(edit) == true else { return }
            guard let row = try workspace.queueCorrection(screen,currentWork,edit,fields,specs) else {
                record = try workspace.cached(screen.path)
                error = "Couldn’t save this correction. Review the visit and your unsent edit."
                return
            }
            editingResult = nil
            clearForm()
            try await finishSave([row],screen)
        }
    }
}
