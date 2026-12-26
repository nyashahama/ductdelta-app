import SwiftUI

extension FieldScreen {
    func displayUnit(_ key:String) -> String { m.specs[key]?.label ?? key }
    func observe(_ kind:String, _ payload:Record) {
        m.submit(event(route.id,kind,payload),Route(.visit,route.id,route.context))
    }

    @ViewBuilder var visit: some View {
        let session = sessionView(data,workspace.queue)
        let card = currentCard(session)
        let events = session.rows("events")
        let status = session.str("status")
        let active = ["active","concluded"].contains(status) && session.str("job_id") == route.context
        let stopped = events.contains(where:safetyStop)
        if session.id != route.id || session.str("job_id") != route.context {
            warning("This visit doesn’t match the job. Return to the work order.",danger:true)
        } else if route.page == .reading {
            if let card, card.int("seq") == route.version { reading(card) }
            else { warning("The check changed. Return to the visit.") }
        } else {
            let symptom = events.first { $0.str("kind") == "symptom" }?.obj("payload").str("text") ?? ""
            if !symptom.isEmpty { copy(symptom,.muted,16,true) }
            if stopped { warning("Safety concern reported. Do not perform this check. Consult your lead.",danger:true) }
            else if active, let card { step(card) }
            else if active, let cause = acceptedCause(session) {
                panel(.sky) {
                    kicker("Cause confirmed")
                    heading(cause,21)
                    copy("Record the work you completed and how you checked the result.")
                }
            } else if active && awaitingCheck(session) {
                VisitProgress(model:m,id:route.id,job:route.context)
            } else if active && events.contains(where:{ $0.flag("pending") || $0.str("kind") == "pending" }) {
                warning("Waiting to sync this visit.")
            } else if active {
                warning("Guidance paused. There’s no verified next check. Consult your lead or record your own findings.")
                if events.last?.str("kind") == "error" { action("Try guidance again",primary:false) { observe("resumed",[:]) } }
            } else { kicker(status.words) }
            if active {
                tools
                if !stopped { correction(events) }
            }
            heading("Visit log",21)
            ForEach(events.indices.reversed().map { $0 },id:\.self) { index in logRow(events[index],stopped:stopped) }
            if active {
                heading("End diagnosis",20)
                options(["fixed_without_app","wrong_asset","escalated","other"].map { ($0,$0.words) },field("end")) { set("end",$0) }
                if !field("end").isEmpty {
                    Confirm("End diagnosis","The job stays open. This ends guided checks for this visit.",danger:true) {
                        m.submit(change(route.id,route.path + "/abandon",["event_id":uuid7(),"reason":field("end")]),Route(.job,route.context))
                    }
                }
            }
        }
    }

    func attach(_ bytes:Data, _ kind:String, _ details:Record) {
        m.perform {
            try workspace.attach(route.id,bytes:bytes,kind:kind,details:details)
            if let row = workspace.queue.last { try await m.finishSave([row],route) }
        }
    }

    @ViewBuilder var tools: some View {
        link("Ask a lead","envelope") { m.go(.help,route.id) }
        link("Record repair","wrench") {
            m.perform {
                let job = try await workspace.get("/jobs/" + route.context)
                try await m.open(Route(.repair,job.id,job.str("asset_id"),job.int("version")))
            }
        }
        heading("Visit notes",21)
        input("note","Observation","Add a private visit note",lines:2)
        action("Save note",primary:false,enabled:!field("note").isEmpty) { observe("note",["text":field("note")]) }
        Photo { bytes in attach(bytes,"photo",field("note").isEmpty ? [:] : ["caption":field("note")]) }
        Voice { bytes,duration in attach(bytes,"audio",["duration_ms":duration]) }
    }

    func logRow(_ row:Record,stopped:Bool) -> some View {
        let p = row.obj("payload"), kind = row.str("kind")
        let content = kind == "correction" ? p.obj("replacement") : p
        let q = content.obj("quantity")
        let quantity = (q["value"] as? NSNumber).map { $0.stringValue + " " + displayUnit(q.str("unit")) } ?? ""
        let text = [content.str("text"),content.str("choice"),content.str("caption"),content.str("reason").words,quantity].joinedNonEmpty()
        return panel {
            kicker([kind.words,row.flag("pending") ? "Waiting to sync" : m.format(row.str("created_at"))].joinedNonEmpty())
            if kind == "step_card" {
                let trusted = reviewedCard(row)
                copy(stopped ? "Guidance withheld" : trusted?.str("title") ?? "Guidance withheld",.ink,16,true)
            } else if !text.isEmpty { copy(text,.ink) }
            if kind == "photo" && !row.flag("pending") {
                link("View photo","photo") { photoID = row.id }
                if photoID == row.id {
                    MediaImage(workspace:workspace,id:row.id,address:"/v1/sessions/\(route.id)/events/\(row.id)/photos/1")
                }
            }
        }
    }

    @ViewBuilder func step(_ card:Record) -> some View {
        let seq = card.int("seq"), kind = card.str("kind")
        let expected = card.obj("expected")
        kicker("Step \(card.int("step"))  /  \(kind.words)")
        ForEach(card.strings("safety"),id:\.self) { warning($0) }
        heading(card.str("title"),28)
        copy(card.str("instruction"),.ink,18)
        if let value = expected["value"] as? NSNumber {
            panel(.sky) {
                kicker("Expected")
                let tolerance = (expected["tolerance"] as? NSNumber).map { " ± " + $0.stringValue } ?? ""
                heading(value.stringValue + tolerance + " " + displayUnit(expected.str("unit")))
            }
        }
        if kind == "conclude" {
            let proposal = card.obj("conclusion")
            panel(.navy) {
                kicker("Proposed cause",.accentMint)
                heading(proposal.str("cause"),22,.white)
                copy(proposal.str("action"),.white)
                ForEach(proposal.rows("parts").indices,id:\.self) { index in
                    let part = proposal.rows("parts")[index]
                    copy([part.str("part_number"),part.str("description")].joinedNonEmpty(),.sky)
                }
            }
            Confirm("Accept cause","Confirm your finding. Work performed and service checks must be entered separately.") {
                decide(seq,true)
            }
            input("reason","If you disagree, explain why",lines:2)
            action("Reject and continue",primary:false,enabled:!field("reason").isEmpty) { decide(seq,false) }
        } else {
            if kind == "test" { action("Enter reading") { m.go(.reading,route.id,route.context,seq) } }
            ForEach(card.strings("choices"),id:\.self) { choice in
                action(choice,primary:false) { observe("answer",["for_card_seq":seq,"choice":choice]) }
            }
            if kind != "test" {
                input("answer","Your answer",lines:2)
                action("Submit answer",enabled:!field("answer").isEmpty) {
                    observe("answer",["for_card_seq":seq,"text":field("answer")])
                }
                if kind == "inspect" {
                    copy("Photo answer",.ink,16,true)
                    Photo { attach($0,"photo",["for_card_seq":seq]) }
                }
            }
            link("Skip or report a concern","exclamationmark.triangle") { showSkip.toggle() }
            if showSkip { skip(seq) }
        }
        ForEach(card.rows("citations").indices,id:\.self) { index in
            let ref = card.rows("citations")[index]
            link(ref.str("label").fallback("Verified reference"),"info.circle",ref.str("claim")) {
                m.go(ref.str("source") == "page" ? .document : .report,ref.id)
            }
        }
        if !card.rows("hypotheses").isEmpty { link("Possible causes","list.bullet") { showCauses.toggle() } }
        if showCauses {
            ForEach(card.rows("hypotheses").indices,id:\.self) { index in copy(card.rows("hypotheses")[index].str("cause")) }
        }
    }

    func decide(_ seq:Int, _ accept:Bool) {
        var body:Record = ["event_id":uuid7(),"card_seq":seq,"decision":accept ? "accept" : "reject"]
        if !accept { body["reason"] = field("reason") }
        m.submit(change(route.id,route.path + "/conclusion",body))
    }

    @ViewBuilder func skip(_ seq:Int) -> some View {
        options(["unsafe","no_access","no_tool","not_applicable","other"].map { ($0,$0.words) },field("skip")) { set("skip",$0) }
        input("why","Details (optional)")
        action("Skip check",primary:false,enabled:!field("skip").isEmpty) {
            var payload: Record = ["for_card_seq":seq,"reason":field("skip")]
            if !field("why").isEmpty { payload["note"] = field("why") }
            observe("skip",payload)
        }
        options(["wrong_unit_type","already_checked","unsafe_suggestion","inaccurate_citation","other"].map { ($0,$0.words) },field("feedback")) {
            set("feedback",$0)
        }
        action("Request another check",primary:false,enabled:!field("feedback").isEmpty) {
            var payload: Record = ["for_card_seq":seq,"reason":field("feedback"),"request_alternative":true]
            if !field("why").isEmpty { payload["note"] = field("why") }
            observe("feedback",payload)
        }
    }

    @ViewBuilder func reading(_ card:Record) -> some View {
        let expected = card.obj("expected").str("unit")
        let specs = m.specs.filter { expected.isEmpty || $0.value.dimension == m.specs[expected]?.dimension }
        let unit = field("unit").fallback(expected)
        let spec = specs[unit]
        let raw = field("reading")
        let number = spec?.parse(raw)
        let unusual = number.map { spec?.unusual($0) == true } ?? false
        HStack {
            heading(raw.fallback("—"),raw.count > 8 ? 26 : 36)
            Text(spec?.label ?? "").foregroundStyle(Color.cobalt).bold()
            Button { set("reading",String(raw.dropLast())) } label: {
                Image(systemName:"delete.left").frame(width:48,height:48)
            }.accessibilityLabel("Delete last digit")
        }
        if specs.count > 1 {
            options(specs.keys.sorted().map { ($0,specs[$0]?.label ?? $0) },unit) { set("unit",$0) }
        }
        if unusual { warning("Outside the usual range. Check the meter and unit.") }
        else if !raw.isEmpty && raw != "-" && number == nil && spec != nil { warning("Check the value and unit.",danger:true) }
        LazyVGrid(columns:Array(repeating:GridItem(.flexible(),spacing:6),count:3),spacing:6) {
            ForEach(Array("123456789±0."),id:\.self) { digit in
                Button { keypress(digit,raw) } label: {
                    Text(String(digit)).font(.custom("Geist-SemiBold",size:23)).foregroundStyle(Color.ink)
                        .frame(maxWidth:.infinity,minHeight:54).background(Color.mist,in:RoundedRectangle(cornerRadius:14))
                }.buttonStyle(.plain).accessibilityLabel(digit == "±" ? "Change sign" : digit == "." ? "Decimal point" : String(digit))
            }
        }
        action(unusual ? "Confirm unusual reading" : "Save reading",enabled:number != nil) {
            if let number {
                observe("reading",["for_card_seq":route.version,"quantity":["unit":unit,"value":number] as Record,
                    "confirmed_out_of_range":unusual])
            }
        }
        copy(card.str("title"),.muted,15)
    }

    func keypress(_ digit: Character, _ raw:String) {
        switch digit {
        case "±": set("reading",raw.hasPrefix("-") ? String(raw.dropFirst()) : "-" + raw)
        case ".": if !raw.contains(".") { set("reading",raw + ".") }
        default: if raw.filter(\.isNumber).count < 15 { set("reading",raw + String(digit)) }
        }
    }

    @ViewBuilder func correction(_ events:[Record]) -> some View {
        if let last = events.last(where:{ ["answer","reading","correction","skip"].contains($0.str("kind")) }),
           !last.flag("pending"),last.str("kind") != "skip" {
            let p = last.obj("payload")
            let prior = last.str("kind") == "correction" ? p.obj("replacement") : p
            let unit = prior.obj("quantity").str("unit")
            link("Correct last result","pencil") { showCorrection.toggle() }
            if showCorrection {
                input("correct",unit.isEmpty ? "Correct answer" : "Correct reading (\(displayUnit(unit)))")
                let number = m.specs[unit]?.parse(field("correct"))
                let unusual = number.map { m.specs[unit]?.unusual($0) == true } ?? false
                action(unusual ? "Confirm unusual correction" : "Save correction",primary:false,
                       enabled:unit.isEmpty ? !field("correct").isEmpty : number != nil) {
                    var replacement:Record = ["v":1,"for_card_seq":prior.int("for_card_seq")]
                    if let number {
                        replacement["quantity"] = ["unit":unit,"value":number] as Record
                        replacement["confirmed_out_of_range"] = unusual
                    } else { replacement["text"] = field("correct") }
                    let seq = p.int("corrects_seq") > 0 ? p.int("corrects_seq") : last.int("seq")
                    observe("correction",["expected_result_id":last.id,"corrects_seq":seq,"replacement":replacement])
                }
            }
        }
    }
}
