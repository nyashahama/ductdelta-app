import AVFoundation
import SwiftUI

struct Voice: View {
    var purpose = "voice note"
    let send: (Data, Int) -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL
    @State private var gate = VoiceGate()
    @State private var take: UUID?
    @State private var audio: AVAudioRecorder?
    @State private var timer: Task<Void,Never>?
    @State private var permission: Task<Void,Never>?
    @State private var denied = false
    @State private var failure = ""
    @State private var review: Data?
    @State private var duration = 0
    @State private var elapsed = 0
    @State private var isHolding = false
    @State private var suppressTap = Date.distantPast

    private var label:String {
        if let _ = audio { return gate.held ? "Release to send \(purpose)" : "Stop and send \(purpose)" }
        if take != nil { return "Preparing microphone…" }
        return "Record \(purpose)"
    }

    var body: some View {
        VStack(spacing:10) {
            if let review {
                copy("Recording limit reached. Send or discard the \(purpose).",.ink)
                action("Send \(purpose)") {
                    guard phase == .active else { return }
                    send(review,duration)
                    self.review = nil
                }
                action("Discard recording",primary:false) { self.review = nil }
            } else if denied {
                warning("Microphone access is off. You can type instead.")
                action("Open Settings",primary:false) {
                    if let url = URL(string:UIApplication.openSettingsURLString) { openURL(url) }
                }
                action("Continue without voice",primary:false) { denied = false }
            } else {
                GeometryReader { proxy in
                    Button {
                        guard Date() > suppressTap, !isHolding else { return }
                        if audio != nil { finish(.send) }
                        else if take == nil { begin(false) }
                    } label: {
                        Label(label,systemImage:audio == nil ? "mic" : "stop.circle.fill")
                            .font(.custom("Geist-SemiBold",size:17)).padding(.horizontal,10)
                            .frame(maxWidth:.infinity,maxHeight:.infinity)
                            .foregroundStyle(audio == nil ? Color.onSecondary : .white)
                            .background(audio == nil ? Color.sky : .cobalt,in:RoundedRectangle(cornerRadius:16))
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint(audio == nil ? "Tap for hands-free recording, or hold and release to send." : label)
                    .simultaneousGesture(hold(proxy.size))
                }.frame(height:72)
                if audio != nil {
                    copy("Recording \(purpose) · \(elapsed) of 59 seconds. \(label).",.ink,16,true)
                } else if take == nil { copy("Tap for hands-free recording or hold and release to send.",.muted,15) }
                if take != nil { action("Cancel recording",primary:false) { finish(.cancel) } }
            }
            if !failure.isEmpty { warning(failure) }
        }
        .onChange(of:phase) { _,value in
            if value == .background || (value != .active && (audio != nil || isHolding)) { finish(.cancel); isHolding = false }
            if value == .active && denied && AVAudioApplication.shared.recordPermission == .granted { denied = false }
        }
        .onReceive(NotificationCenter.default.publisher(for:AVAudioSession.interruptionNotification)) { notification in
            // The end of an earlier interruption must not cancel a fresh take.
            let type = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            if type != AVAudioSession.InterruptionType.ended.rawValue { interrupt() }
        }
        .onReceive(NotificationCenter.default.publisher(for:AVAudioSession.mediaServicesWereLostNotification)) { _ in interrupt() }
        .onReceive(NotificationCenter.default.publisher(for:AVAudioSession.mediaServicesWereResetNotification)) { _ in interrupt() }
        .onDisappear { finish(.cancel); review = nil }
    }

    private func hold(_ size:CGSize) -> some Gesture {
        LongPressGesture(minimumDuration:0.42,maximumDistance:12)
            .sequenced(before:DragGesture(minimumDistance:0))
            .onChanged { value in
                guard case .second(true,let drag) = value else { return }
                if !isHolding && take == nil { isHolding = true; begin(true) }
                if isHolding,let drag,!CGRect(origin:.zero,size:size).contains(drag.location) { finish(.cancel) }
            }
            .onEnded { _ in
                guard isHolding else { return }
                isHolding = false
                suppressTap = Date().addingTimeInterval(0.4)
                if gate.held { finish(.release) }
            }
    }

    private func begin(_ held:Bool) {
        guard phase == .active,take == nil else { return }
        failure = ""
        let id = gate.begin(held:held)
        take = id
        permission = Task { @MainActor in
            let access = await AVAudioApplication.requestRecordPermission()
            guard take == id,!Task.isCancelled else { return }
            guard access else { finish(.cancel); denied = true; return }
            for _ in 0..<30 {
                if phase != .inactive || Task.isCancelled { break }
                try? await Task.sleep(for:.milliseconds(50))
            }
            guard take == id,!Task.isCancelled else { return }
            guard gate.canStart(id,active:phase == .active),!held || isHolding else { finish(.cancel); return }
            start(id)
        }
    }

    private func start(_ id:UUID) {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(uuid7() + ".m4a")
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record)
            try session.setActive(true)
            let recorder = try AVAudioRecorder(url:url,settings:[
                AVFormatIDKey:kAudioFormatMPEG4AAC, AVSampleRateKey:44100,AVNumberOfChannelsKey:1,AVEncoderBitRateKey:64000])
            guard recorder.record(forDuration:60) else { throw ServiceError("Recording unavailable.") }
            audio = recorder
            elapsed = 0
            timer = Task { @MainActor in
                while !Task.isCancelled && take == id && elapsed < 59 {
                    try? await Task.sleep(for:.seconds(1))
                    guard !Task.isCancelled,take == id else { return }
                    guard recorder.isRecording else { interrupt(); return }
                    elapsed += 1
                }
                if take == id && !Task.isCancelled { finish(.limit) }
            }
        } catch {
            try? AVAudioSession.sharedInstance().setActive(false)
            try? FileManager.default.removeItem(at:url)
            finish(.cancel)
            failure = "Microphone unavailable. You can type instead."
        }
    }

    private func interrupt() {
        guard take != nil else { return }
        finish(.cancel)
        failure = "Recording interrupted. Try again or type instead."
    }

    private func finish(_ reason:TakeEnd) {
        guard let id = take else { return }
        take = nil
        if isHolding && reason == .cancel { suppressTap = Date().addingTimeInterval(0.4) }
        timer?.cancel()
        permission?.cancel()
        let recording = audio?.isRecording == true
        let result = gate.finish(id,reason:phase == .active ? reason : .cancel,recording:recording)
        guard let recorder = audio else { return }
        let seconds = recording ? recorder.currentTime : 0
        recorder.stop()
        audio = nil
        try? AVAudioSession.sharedInstance().setActive(false,options:.notifyOthersOnDeactivation)
        defer { try? FileManager.default.removeItem(at:recorder.url) }
        if !recording && reason != .cancel { failure = "Recording interrupted. Try again or type instead." }
        guard result != .discard else { return }
        guard seconds >= 0.5,seconds <= 60,let bytes = try? Data(contentsOf:recorder.url),!bytes.isEmpty else {
            failure = "Recording too short or interrupted. Try again or type instead."
            return
        }
        let ms = Int(seconds*1000)
        if result == .review { duration = ms; review = bytes }
        else { send(bytes,ms) }
    }
}
