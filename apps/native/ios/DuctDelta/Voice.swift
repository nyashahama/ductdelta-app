import AVFoundation
import SwiftUI
import UIKit

// Wait for a deliberate hold. The list can recognize a pan until then.
@available(iOS 18.0, *)
private struct VoicePress: UIGestureRecognizerRepresentable {
    let handle: (UIGestureRecognizer.State, CGPoint) -> Void

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let press = UILongPressGestureRecognizer()
        press.minimumPressDuration = 0.42
        press.allowableMovement = 12
        return press
    }

    func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        handle(recognizer.state, context.converter.localLocation)
    }
}

private extension View {
    @ViewBuilder
    func voicePress(
        _ fallback: some Gesture,
        handle: @escaping (UIGestureRecognizer.State, CGPoint) -> Void
    ) -> some View {
        if #available(iOS 18.0, *) {
            gesture(VoicePress(handle: handle))
        } else {
            simultaneousGesture(fallback)
        }
    }
}

/// Reveal each change of controls once. Timer updates and a held finger
/// must never pull the page away from the technician.
struct VoiceReveal: PreferenceKey, Equatable {
    enum Stage: Equatable {
        case recording, review, permission
        case failure(UUID)
    }

    let control: UUID
    let stage: Stage
    static let defaultValue: VoiceReveal? = nil

    static func reduce(value: inout VoiceReveal?, nextValue: () -> VoiceReveal?) {
        value = nextValue() ?? value
    }
}

struct Voice: View {
    let purpose: VoicePurpose
    let send: (Data, Int) -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL
    @State private var gate = VoiceGate()
    @State private var take: UUID?
    @State private var audio: AVAudioRecorder?
    @State private var timer: Task<Void, Never>?
    @State private var permission: Task<Void, Never>?
    @State private var denied = false
    @State private var control = UUID()
    @State private var failure: (take: UUID, message: String)?
    @State private var review: Data?
    @State private var duration = 0
    @State private var elapsed = 0
    @State private var isHolding = false
    @State private var targetSize = CGSize.zero
    @GestureState private var pressing = false
    @State private var suppressTap = Date.distantPast

    private var label: String {
        if audio != nil { return purpose.recording(held: gate.held) }
        if take != nil { return VoiceStrings.preparing }
        return VoiceStrings.record(purpose.name)
    }

    private var reveal: VoiceReveal? {
        if let failure { return VoiceReveal(control: control, stage: .failure(failure.take)) }
        if review != nil { return VoiceReveal(control: control, stage: .review) }
        if denied { return VoiceReveal(control: control, stage: .permission) }
        if audio != nil && !gate.held { return VoiceReveal(control: control, stage: .recording) }
        return nil
    }

    var body: some View {
        VStack(spacing: 10) {
            if let review {
                copy(VoiceStrings.ready(purpose.name), .ink)
                action(purpose.commit) {
                    guard phase == .active else { return }
                    send(review, duration)
                    self.review = nil
                }
                action(VoiceStrings.discard, primary: false) { self.review = nil }
            } else if denied {
                warning(VoiceStrings.denied)
                action(VoiceStrings.settings, primary: false) {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
                action(VoiceStrings.continueWithout, primary: false) { denied = false }
            } else {
                Button {
                    guard Date() > suppressTap, !isHolding else { return }
                    if audio != nil { finish(.send) } else if take == nil { begin(false) }
                } label: {
                    Label(label, systemImage: audio == nil ? "mic" : "stop.circle.fill")
                        .font(.custom("Geist-SemiBold", size: 17))
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(12)
                        .frame(maxWidth: .infinity, minHeight: 64)
                        .foregroundStyle(audio == nil ? Color.onSecondary : .white)
                        .background(audio == nil ? Color.sky : .cobalt, in: RoundedRectangle(cornerRadius: 16))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint(audio == nil ? purpose.hint : label)
                .onGeometryChange(for: CGSize.self) {
                    $0.size
                } action: {
                    targetSize = $0
                }
                .voicePress(hold(targetSize), handle: handlePress)
                .onChange(of: pressing) { _, down in
                    guard !down, isHolding else { return }
                    // A scroll or a system interruption can cancel a gesture
                    // without delivering its successful onEnded callback.
                    let previous = take
                    Task { @MainActor in
                        await Task.yield()
                        guard !pressing, isHolding, take == previous else { return }
                        finish(.cancel)
                        isHolding = false
                    }
                }
                if audio != nil {
                    copy(VoiceStrings.recording(purpose.name, elapsed, label), .ink, 16, true)
                } else if take == nil && failure == nil {
                    copy(purpose.hint, .muted, 15)
                }
                if take != nil { action(VoiceStrings.cancel, primary: false) { finish(.cancel) } }
            }
            if let failure { warning(failure.message) }
        }
        // Keep the scroll target stable through retries and gesture changes.
        .id(control)
        .preference(key: VoiceReveal.self, value: reveal)
        .onChange(of: phase) { _, value in
            if value == .background || (value != .active && (audio != nil || isHolding)) {
                finish(audio == nil ? .cancel : .interrupt)
                isHolding = false
            }
            if value == .active && denied && AVAudioApplication.shared.recordPermission == .granted {
                denied = false
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) {
            notification in
            // The end of an earlier interruption must not cancel a fresh take.
            let type = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            if type != AVAudioSession.InterruptionType.ended.rawValue { interrupt() }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.mediaServicesWereLostNotification)) {
            _ in interrupt()
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.mediaServicesWereResetNotification)) {
            _ in interrupt()
        }
        .onDisappear {
            finish(.cancel)
            review = nil
        }
    }

    private func handlePress(_ state: UIGestureRecognizer.State, _ point: CGPoint) {
        let inside = CGRect(origin: .zero, size: targetSize).contains(point)
        switch state {
        case .began:
            guard inside, !isHolding, take == nil else { return }
            isHolding = true
            begin(true)
        case .changed:
            if isHolding && !inside { finish(.cancel) }
        case .ended, .cancelled, .failed:
            guard isHolding else { return }
            isHolding = false
            suppressTap = Date().addingTimeInterval(0.4)
            if gate.held { finish(state == .ended && inside ? .release : .cancel) }
        default: break
        }
    }

    private func hold(_ size: CGSize) -> some Gesture {
        LongPressGesture(minimumDuration: 0.42, maximumDistance: 12)
            .sequenced(before: DragGesture(minimumDistance: 0))
            .updating($pressing) { _, active, _ in active = true }
            .onChanged { value in
                guard case .second(true, let drag) = value else { return }
                if !isHolding && take == nil {
                    isHolding = true
                    begin(true)
                }
                if isHolding, let drag, !CGRect(origin: .zero, size: size).contains(drag.location) {
                    finish(.cancel)
                }
            }
            .onEnded { _ in
                guard isHolding else { return }
                isHolding = false
                suppressTap = Date().addingTimeInterval(0.4)
                if gate.held { finish(.release) }
            }
    }

    private func begin(_ held: Bool) {
        guard phase == .active, take == nil else { return }
        failure = nil
        let id = gate.begin(held: held)
        take = id
        permission = Task { @MainActor in
            let access = await AVAudioApplication.requestRecordPermission()
            guard take == id, !Task.isCancelled else { return }
            guard access else {
                finish(.cancel)
                denied = true
                return
            }
            for _ in 0..<30 {
                if phase != .inactive || Task.isCancelled { break }
                try? await Task.sleep(for: .milliseconds(50))
            }
            guard take == id, !Task.isCancelled else { return }
            guard gate.canStart(id, active: phase == .active), !held || isHolding else {
                finish(.cancel)
                return
            }
            start(id)
        }
    }

    private func start(_ id: UUID) {
        let url = VoiceScratch.current.next(in: FileManager.default.temporaryDirectory)
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record)
            try session.setActive(true)
            let recorder = try AVAudioRecorder(
                url: url,
                settings: [
                    AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44100, AVNumberOfChannelsKey: 1,
                    AVEncoderBitRateKey: 64000,
                ])
            guard recorder.prepareToRecord() else { throw ServiceError(VoiceStrings.unavailable) }
            try FileManager.default.setAttributes(
                [.protectionKey: FileProtectionType.complete], ofItemAtPath: recorder.url.path)
            guard recorder.record(forDuration: 60) else { throw ServiceError(VoiceStrings.unavailable) }
            let clock = VoiceTimer(start: .now)
            audio = recorder
            elapsed = 0
            timer = Task { @MainActor in
                while !Task.isCancelled && take == id {
                    guard recorder.isRecording else {
                        interrupt()
                        return
                    }
                    let tick = clock.tick(at: .now)
                    elapsed = tick.elapsed
                    guard let next = tick.next else {
                        finish(.limit)
                        return
                    }
                    try? await Task.sleep(until: next, tolerance: .milliseconds(20))
                }
            }
        } catch {
            try? AVAudioSession.sharedInstance().setActive(false)
            try? FileManager.default.removeItem(at: url)
            finish(.cancel)
            failure = (id, VoiceStrings.noMicrophone)
        }
    }

    private func interrupt() {
        finish(.interrupt)
    }

    private func finish(_ reason: TakeEnd) {
        guard let id = take else { return }
        take = nil
        if isHolding && (reason == .cancel || reason == .interrupt) {
            suppressTap = Date().addingTimeInterval(0.4)
        }
        timer?.cancel()
        permission?.cancel()
        let recording = audio?.isRecording == true
        let result = gate.finish(id, reason: reason, recording: recording && phase == .active)
        guard let recorder = audio else { return }
        let seconds = recording ? recorder.currentTime : 0
        recorder.stop()
        audio = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        defer { try? FileManager.default.removeItem(at: recorder.url) }
        switch result {
        case .discard: return
        case .interrupted:
            failure = (id, VoiceStrings.interrupted)
            return
        case .review, .submit: break
        }
        guard seconds >= 0.5, seconds <= 60, let bytes = try? Data(contentsOf: recorder.url), !bytes.isEmpty else {
            failure = (id, VoiceStrings.tooShort)
            return
        }
        let ms = Int(seconds * 1000)
        if result == .review {
            duration = ms
            review = bytes
        } else {
            // Isolated simulator build. Stop before the submission callback.
            failure = (id, "The held recording reached submit.")
        }
    }
}
