import SwiftUI

struct VisitProgress: View {
    let model: FieldModel
    let id: String
    let job: String
    var order:Record? = nil
    private var day:Bool { order != nil }
    @Environment(\.scenePhase) private var phase
    @State private var snapshot: Record = [:]
    @State private var stage = ""
    @State private var paused = false
    @State private var longWait = false
    @State private var failed = false

    var body: some View {
        let cursor = day ? 0 : model.record.rows("events").last?.int("seq") ?? 0
        let key = [id,String(cursor),String(model.refreshNumber)].joined(separator:"/")
        VStack(alignment:.leading,spacing:10) {
            if day {
                let visit = model.workspace.displayVisit(snapshot)
                let preview = visitPreview(visit,stage)
                copy(preview,.accentMint,16,true)
                if let order, let next = dayShortcut(order,visit,model.user.id,model.workspace.drafts,model.workspace.queue) {
                    let draft = model.dayDetails(next,visit)
                    copy(draft,.white,16,true)
                    action(next.title) { model.perform { try await model.open(next.route) } }
                        .accessibilityHint([preview,draft].joinedNonEmpty())
                } else if failed {
                    copy("Visit details unavailable.",.white,15)
                    action("Retry visit",primary:false) { model.resume() }
                }
            } else if failed || model.workspace.offline {
                copy("Waiting for a connection to check the latest evidence.")
                action("Check connection",primary:false) { model.resume() }
            } else if paused {
                copy("Still working in the background. Refresh to check again, or add a note or photo below.")
                action("Refresh visit",primary:false) { model.resume() }
            } else {
                ProgressView(progressLabel(stage))
                if longWait { action("Stop waiting",primary:false) { paused = true } }
            }
        }.task(id:key) {
            paused = false
            longWait = false
            stage = ""
            guard !day else { return }
            try? await Task.sleep(for:.seconds(10))
            if !Task.isCancelled { longWait = true }
        }.task(id:key + (phase == .active && !paused ? "/live" : "/idle")) {
            guard phase == .active, !paused, !id.isEmpty else { return }
            failed = false
            do {
                try await model.workspace.observeVisit(id,job:job,initial:day ? nil : model.record,
                    progress:{ stage = $0 }) { data in
                    if day { snapshot = data }
                    else if model.route == Route(.visit,id,job) && !model.busy { model.record = data }
                }
            } catch {
                if Task.isCancelled { return }
                snapshot = [:]
                failed = true
                model.streamFailed(error)
            }
        }
    }
}
