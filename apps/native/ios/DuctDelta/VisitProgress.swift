import SwiftUI

struct VisitProgress: View {
    let model: FieldModel
    let id: String
    let job: String
    @Environment(\.scenePhase) private var phase
    @State private var stage = ""
    @State private var paused = false
    @State private var longWait = false
    @State private var failed = false
    @State private var deferred: StreamRefresh?

    var body: some View {
        let cursor = model.record.rows("events").last?.int("seq") ?? 0
        let key = [id, job, String(cursor), String(model.refreshNumber)].joined(separator: "/")
        VStack(alignment: .leading, spacing: 10) {
            if failed || model.workspace.offline {
                copy("Waiting for a connection to check the latest evidence.")
                action("Check connection", primary: false) { model.resume() }
            } else if paused {
                copy("Still working in the background. Refresh to check again, or add a note or photo below.")
                action("Refresh visit", primary: false) { model.resume() }
            } else {
                ProgressView(progressLabel(stage))
                if longWait { action("Stop waiting", primary: false) { paused = true } }
            }
        }.task(id: key) {
            paused = false
            longWait = false
            stage = ""
            try? await Task.sleep(for: .seconds(10))
            if !Task.isCancelled { longWait = true }
        }.task(id: key + (phase == .active && !paused ? "/live" : "/idle")) {
            guard phase == .active, !paused, !id.isEmpty else { return }
            failed = false
            let stream = StreamRefresh(route: Route(.visit, id, job), epoch: model.workspace.epoch)
            do {
                try await model.workspace.observeVisit(
                    id, job: job, initial: model.record,
                    progress: { stage = $0 }
                ) { data in
                    guard model.route == stream.route else { return }
                    if !model.busy {
                        model.record = data
                    } else if stream.advances(data, model.record) {
                        deferred = stream
                    }
                }
            } catch {
                if Task.isCancelled { return }
                failed = true
                model.streamFailed(error)
            }
        }.task(id: model.busy ? nil : deferred) {
            guard !Task.isCancelled, !model.busy, let deferred else { return }
            self.deferred = nil
            do {
                if let latest = try deferred.latest(model.workspace, model.route, model.record, busy: model.busy) {
                    model.record = latest
                }
            } catch { failed = true }
        }
    }
}
