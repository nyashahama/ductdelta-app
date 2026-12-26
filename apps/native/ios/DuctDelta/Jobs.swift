import SwiftUI

extension Dictionary where Key == String, Value == Any {
    var historyID: String { str("job_id") }
    var site: String { str("site_name").fallback(str("manufacturer_text")).fallback("Unit to identify") }
}

extension FieldScreen {
    func jobSearch() {
        let view = route.page == .day ? "day" : route.page == .history ? "history" : ""
        m.search(query("/jobs",[("assigned",field("assigned").fallback("me")),("q",field("q")),("include","details"),("limit","50"),("view",view)]))
    }

    var visibleJobs: [Record] {
        let source = m.results["items"] != nil ? m.results : data
        let queued = workspace.queue.filter { $0.str("path") == "/v1/jobs" && $0["error"] == nil }
            .map { $0.obj("body").adding(["status":"waiting_to_sync"]) }
        var unique = Set<String>()
        let all = (route.page == .history ? [] : queued) + source.rows("items")
        return all.map { jobView($0.adding($0.obj("details")),workspace.queue) }.filter { job in
            guard unique.insert(job.id).inserted else { return false }
            if route.page != .find || m.results["items"] != nil || field("q").isEmpty { return true }
            let text = [job.str("reported_fault"),job.str("external_ref"),job.obj("asset").site,job.obj("asset").equipment].joinedNonEmpty()
            return text.localizedCaseInsensitiveContains(field("q"))
        }
    }

    @ViewBuilder var jobs: some View {
        let today = route.page == .day
        let orders = visibleJobs
        if today {
            kicker(m.format(Date(),"EEEE, d MMMM"))
            HStack {
                heading("Your day",35)
                Button("History") { m.go(.history) }.frame(minHeight:48)
            }
            if workspace.previous != nil || !workspace.moveProblem.isEmpty {
                link("Review earlier work","arrow.triangle.2.circlepath","Earlier version of DuctDelta") { m.go(.sync) }
            }
            if m.lead { link("Lead inbox","envelope") { m.go(.inbox) } }
        }
        if m.lead {
            options([("me","My work"),("anyone","All jobs")],field("assigned").fallback("me")) {
                set("assigned",$0)
                m.results = [:]
                jobSearch()
            }
        }
        if route.page == .find {
            input("q","Site, unit, reference or issue","Search work orders",done:jobSearch)
            action("Search",symbol:"magnifyingglass",jobSearch)
        }
        if orders.isEmpty && !m.busy {
            if today { StudioPhoto(1,1,height:150) }
            heading(today ? "No visits scheduled" : "No matching jobs")
            copy(today ? "Refresh to check for assignments or start a new job." : "Try another search or check your connection.")
            if today { action("New job",symbol:"plus") { m.go(.new) } }
        }
        if today {
            jobGroup("In progress", orders.filter { $0.str("status") == "in_progress" },active:true)
            jobGroup("Up next", orders.filter { !["closed","cancelled","in_progress"].contains($0.str("status")) })
            jobGroup("Recently finished",orders.filter { ["closed","cancelled"].contains($0.str("status")) })
        } else { jobGroup("",orders) }
        let results = m.results["items"] != nil
        if !(results ? m.results : data).str("next_cursor").isEmpty {
            action("Show more",primary:false) { if results { m.search("",append:true) } else { m.more() } }
        }
    }

    @ViewBuilder func jobGroup(_ label: String, _ jobs: [Record], active: Bool = false) -> some View {
        if !jobs.isEmpty && !label.isEmpty { kicker("\(label)   /   \(jobs.count)",.muted) }
        ForEach(jobs,id:\.id) { job in
            let unit = job.obj("asset")
            Button { m.go(.job,job.id) } label: {
                panel(active ? .navy : .mist) {
                    HStack {
                        kicker([job.str("external_ref"),job.flag("pending") ? "Waiting to sync" : job.str("status").words].joinedNonEmpty(),active ? .accentMint : .cobalt)
                        Image(systemName:"chevron.right").foregroundStyle(active ? Color.white : .ink)
                    }
                    heading(unit.site,active ? 26 : 21,active ? .white : .ink)
                    if !job.str("reported_fault").isEmpty { copy(job.str("reported_fault"),active ? .white : .ink,17) }
                    if !unit.equipment.isEmpty { copy(unit.equipment,active ? .sky : .muted,15) }
                    copy([job.str("assigned_to") == m.user.id ? "" : job.obj("assignee").str("name"),
                          m.format(job.str("closed_at").fallback(job.str("opened_at")))].joinedNonEmpty(),active ? .sky : .muted,14)
                    if active && assignedWork(job,m.user.id) {
                        if !job.obj("session").id.isEmpty {
                            VisitProgress(model:m,id:job.obj("session").id,job:job.id,day:true)
                        }
                        Text("Continue visit").font(.custom("Geist-SemiBold",size:17)).foregroundStyle(.white)
                            .frame(maxWidth:.infinity,minHeight:54).background(Color.cobalt,in:RoundedRectangle(cornerRadius:16))
                    }
                }
            }.buttonStyle(.plain).accessibilityIdentifier("job-" + job.id)
        }
    }

    @ViewBuilder var workOrder: some View {
        switch route.page {
        case .new:
            heading("What’s the issue?",30)
            copy("Describe the fault as reported. You can identify the unit next.")
            input("fault","Reported issue","What did the customer notice?",lines:3)
            options(["No cooling","No heat","Water leak","Unusual noise"].map { ($0,$0) },field("fault")) { set("fault",$0) }
            action("Create job") {
                m.perform {
                    let id = uuid7()
                    let row = change(id,"/jobs",["id":id,"reported_fault":try m.required("fault","the reported issue")])
                    try await m.save([row],Route(.job,id))
                }
            }
        case .job: jobDetail
        case .unit: equipment
        case .identify: identify
        case .start: startCheck
        default: EmptyView()
        }
    }

    @ViewBuilder var earlierSafety:some View {
        if let log = safetyLog(data) {
            warning("A safety concern was reported during an earlier diagnosis. Check the original equipment and consult your lead.",danger:true)
            link("Review safety concern","exclamationmark.triangle",m.format(log.str("ended_at"))) {
                m.go(.log,log.id,data.id)
            }
        }
    }

    @ViewBuilder var jobDetail: some View {
        let unit = data.obj("asset"), session = data.obj("session")
        let version = data.int("version"), id = route.id
        let active = ["active","concluded"].contains(session.str("status"))
        let mine = assignedWork(data,m.user.id)
        kicker([data.str("external_ref"),data.str("status").words].joinedNonEmpty())
        heading(unit.site,29)
        if !unit.str("site_address").isEmpty { copy(unit.str("site_address")) }
        panel {
            kicker("Reported issue")
            copy(data.str("reported_fault").fallback("No issue recorded"),.ink,19,true)
            copy([data.obj("assignee").str("name"),m.format(data.str("opened_at"))].joinedNonEmpty(),.muted,15)
            if !unit.id.isEmpty && data.flag("pending") { copy(unit.equipment,.ink,16,true) }
            else if !unit.id.isEmpty { link(unit.equipment,"wrench","Unit details and history") { m.go(.unit,unit.id) } }
        }
        if data.flag("pending") {
            if data.flag("can_identify") {
                copy("Saved on this phone. Identify the equipment now or after sync.")
                action("Identify unit") { m.go(.identify,id,"",version) }
            } else {
                warning(data.flag("refused") ? "Review changes that couldn’t sync." : "Saved on this phone. Sync before continuing.")
                action("Check sync",primary:false) { m.go(.sync) }
            }
        }
        earlierSafety
        if m.results.obj("pending")["result"] != nil { planSummary(m.results) }
        if mine && !data.flag("pending") {
            if !data.str("asset_id").isEmpty && unit.id.isEmpty { warning("Unit details unavailable. Refresh before continuing.") }
            else if unit.id.isEmpty { action("Identify unit") { m.go(.identify,id,"",version) } }
            else {
                if active {
                    action(session.str("status") == "concluded" ? "Review diagnosis" : "Continue diagnosis") {
                        m.go(.visit,session.id,id)
                    }
                } else { action("Start diagnosis") { m.go(.start,id,unit.id,version) } }
                action("Record repair",primary:false) { m.go(.repair,id,unit.id,version) }
                let planDraft = Route(.plan,id,unit.id,version).draft
                let title = workspace.drafts[planDraft] != nil ? "Continue follow-up draft" : m.results.obj("pending").isEmpty ? "Leave a follow-up" : "Review follow-up"
                link(title,"calendar") { m.go(.plan,id,unit.id,version) }
                link("Unit manuals","book") { m.go(.library,unit.id,unit.str("equipment_model_id")) }
                if !active { link("Change unit","pencil") { m.go(.identify,id,"",version) } }
            }
        }
        let reports = data.strings("fix_record_ids").isEmpty ? [data.str("fix_record_id")].filter { !$0.isEmpty } : data.strings("fix_record_ids")
        ForEach(reports,id:\.self) { report in
            link(report == reports.first ? "Service report" : "Earlier report","checkmark.circle") { m.go(.report,report) }
        }
        if (!active || !mine) && !session.id.isEmpty { link("Diagnosis log","list.bullet") { m.go(.log,session.id,id) } }
        if !mine && !unit.id.isEmpty { link("Unit manuals","book") { m.go(.library,unit.id,unit.str("equipment_model_id")) } }
        ForEach(data.rows("ended_diagnoses").filter { $0.id != session.id },id:\.id) { ended in
            link("Earlier diagnosis","list.bullet",[ended.str("reason").words,m.format(ended.str("ended_at"))].joinedNonEmpty()) {
                m.go(.log,ended.id,id)
            }
        }
        if mine && data.str("status") == "open" && !active && !data.flag("pending") {
            Confirm("Cancel job","This removes the job from active work.",danger:true) {
                m.submit(change(id,"/jobs/\(id)/cancel",[:],version:version),Route(.day))
            }
        }
    }

    @ViewBuilder var equipment: some View {
        kicker(data.site)
        heading(data.equipment,27)
        copy(data.str("site_address"))
        copy([data.str("refrigerant"),data.str("voltage"),data.str("installed_on")].joinedNonEmpty())
        if !data.str("nameplate_photo_key").isEmpty {
            MediaImage(workspace:workspace,id:"plate-" + route.id,address:"/v1/assets/\(route.id)/nameplate")
        }
        link("Unit manuals","book") { m.go(.library,route.id,data.str("equipment_model_id")) }
        heading("Service history")
        if data.rows("history").isEmpty { copy("No previous visits.") }
        ForEach(data.rows("history"),id:\.historyID) { item in
            panel {
                kicker([m.format(item.str("opened_at")),item.str("status").words].joinedNonEmpty())
                copy(item.str("reported_fault"),.ink,17,true)
                copy(item.str("root_cause"))
                if item.flag("can_open_job") { link("View job") { m.go(.job,item.str("job_id")) } }
                if !item.str("fix_record_id").isEmpty { link("View report") { m.go(.report,item.str("fix_record_id")) } }
            }
        }
    }

    @ViewBuilder var startCheck: some View {
        earlierSafety
        let unit = data.obj("asset"), existing = data.obj("session")
        let comparing = ["active","concluded"].contains(existing.str("status"))
        if route.context != unit.id || !["open","in_progress"].contains(data.str("status")) {
            warning("The unit or job changed. Review the work order.")
        } else {
            heading(unit.site)
            copy(unit.equipment)
            if !unit.flag("has_manuals") { warning("No matching manual is available. Check the model and use verified references only.") }
            if comparing && m.results.id != existing.id {
                warning("Review the current visit before continuing.")
                action("Reload visit") { m.perform { try await m.load() } }
            } else {
                if comparing {
                    panel(.sky) {
                        kicker("Diagnosis already started")
                        copy(m.results.rows("events").first { $0.str("kind") == "symptom" }?.obj("payload").str("text") ?? "",.ink,17,true)
                        copy("Compare the original issue with your unsent observations below.")
                    }
                }
                startEvidence(unit,comparing)
            }
        }
    }

    @ViewBuilder func startEvidence(_ unit:Record,_ comparing:Bool) -> some View {
        input("symptom",comparing ? "Your observation" : "Confirm the symptom",data.str("reported_fault"),lines:3)
        if !data.str("reported_fault").isEmpty {
            action("Use reported issue",primary:false) { set("symptom",data.str("reported_fault")) }
        }
        if !comparing && field("pendingAudio").isEmpty && field("issueAudio").isEmpty {
            Voice(purpose:"symptom") { bytes,_ in
                m.perform {
                    let key = try await workspace.upload(bytes,kind:"audio")
                    let text = try await workspace.request("/jobs/\(route.id)/symptom-transcript",method:"POST",
                        body:["audio_key":key,"expected_asset_id":unit.id])
                    guard !text.str("text").trimmed.isEmpty else { throw ServiceError("No words transcribed. Try again or type the symptom.") }
                    set("transcript",text.str("text"))
                    set("pendingAudio",key)
                }
            }
        }
        if !field("pendingAudio").isEmpty {
            input("transcript","Review transcription",lines:3)
            copy("Review the words before you attach the recording. You can remove the audio and keep the text.")
            if !field("transcript").isEmpty {
            action("Append to symptom",primary:false) {
                set("symptom",field("symptom").fallback(data.str("reported_fault")) + "\n" + field("transcript"))
                set("issueAudio",field("pendingAudio")); set("pendingAudio",""); set("transcript","")
            }
            action("Use transcription",primary:false) {
                set("symptom",field("transcript")); set("issueAudio",field("pendingAudio"))
                set("pendingAudio",""); set("transcript","")
            }
            }
            link("Discard recording",danger:true) { set("transcript",""); set("pendingAudio","") }
        } else {
            if !field("issueAudio").isEmpty {
                copy(comparing ? "Only the reviewed text can be added to an existing visit." : "Reviewed audio will be attached to the symptom.",.ink)
                link("Remove audio and keep text","minus.circle") { set("issueAudio","") }
            }
            startAttachments(comparing)
        }
    }

    @ViewBuilder func startAttachments(_ comparing:Bool) -> some View {
        let photos = m.startPhotos
        if photos.count < 10 && (!comparing || m.results.str("status") == "active") {
            Photo { bytes in m.perform {
                guard let index = (0..<10).first(where:{ field("issuePhoto\($0)").isEmpty }) else { return }
                set("issuePhoto\(index)",try await workspace.upload(bytes,kind:"photo"))
            } }
        }
        if !photos.isEmpty {
            copy("Photos attached · \(photos.count)",.cobalt)
            link("Remove last photo",danger:true) {
                if let last = (0..<10).last(where:{ !field("issuePhoto\($0)").isEmpty }) { set("issuePhoto\(last)","") }
            }
        }
        if comparing {
            if m.results.str("status") == "active" { action("Add new observations to visit") { m.addToCurrent() } }
            Confirm("Continue without adding","Discard this unsent issue and its photos?",danger:true) {
                m.perform { try await m.finishStart(m.results.id) }
            }
        } else { action("Start diagnosis") { m.startDiagnosis() } }
    }
}
