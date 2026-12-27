import Network
import SwiftUI

@MainActor
struct Connectivity: ViewModifier {
    let model: FieldModel
    @Environment(\.scenePhase) private var phase
    @State private var monitor: NWPathMonitor?
    @State private var recovery: NetworkRecovery?

    private var activeEpoch: Int? {
        guard phase == .active, model.signedIn, model.workspace.signedIn,
            !model.locked, !model.workspace.updateRequired
        else { return nil }
        return model.workspace.epoch
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: activeEpoch, initial: true) { _, epoch in
                stop()
                guard let epoch else { return }
                let next = NWPathMonitor()
                monitor = next
                recovery = NetworkRecovery(epoch: epoch)
                next.pathUpdateHandler = { [weak next] path in
                    let online = path.status == .satisfied
                    DispatchQueue.main.async { [weak next] in
                        // Cancellation can race with an already delivered path.
                        guard let next, monitor === next else { return }
                        if !online, activeEpoch == epoch { model.record = model.route.markSaved(model.record) }
                        recovery?.observe(online: online)
                        recover()
                    }
                }
                next.start(queue: .main)
            }
            .onChange(of: model.workspace.offline) { _, offline in
                if offline, activeEpoch != nil { model.record = model.route.markSaved(model.record) }
            }
            .onChange(of: model.busy) { _, busy in if !busy { recover() } }
            .onDisappear { stop() }
    }

    private func stop() {
        monitor?.cancel()
        monitor = nil
        recovery = nil
    }

    private func recover() {
        let epoch = activeEpoch
        guard recovery?.take(epoch: epoch, busy: model.busy, retryIn: model.workspace.retryIn()) == true,
            let monitor, model.flush()
        else { return }
        model.perform {
            guard self.monitor === monitor, self.activeEpoch == epoch else { return }
            try await model.refresh()
        }
    }
}
