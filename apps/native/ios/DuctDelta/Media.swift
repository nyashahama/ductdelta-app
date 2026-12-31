import AVFoundation
import CoreTransferable
import ImageIO
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

// Decode at display/capture size and apply EXIF orientation (including mirrors)
// before creating a fresh JPEG. No full-resolution album copy is needed.
private func thumbnail(_ source: CGImageSource?, edge: Int) -> CGImage? {
    guard let source else { return nil }
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceThumbnailMaxPixelSize: edge,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
}

private struct AlbumCapture: Transferable {
    let bytes: Data
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .image) { received in
            let file = received.file
            return try await Task.detached(priority: .userInitiated) {
                let source = CGImageSourceCreateWithURL(file as CFURL, nil)
                guard let image = thumbnail(source, edge: photoEdge),
                    let encoded = UIImage(cgImage: image).jpegData(compressionQuality: 0.85)
                else {
                    throw ServiceError(MediaStrings.openFailed)
                }
                return AlbumCapture(bytes: encoded)
            }.value
        }
    }
}

private func cameraData(_ photo: UIImage) -> Data? {
    let ratio = photoScale(photo.size.width, photo.size.height)
    guard ratio > 0 else { return nil }
    let size = CGSize(width: photo.size.width * ratio, height: photo.size.height * ratio)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    return UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.85) { _ in
        photo.draw(in: CGRect(origin: .zero, size: size))
    }
}

private enum PhotoSource { case camera, album }

private struct PhotoLauncher: EnvironmentKey {
    static let defaultValue: @MainActor (PhotoScope, PhotoSource) -> Void = { _, _ in }
}

extension EnvironmentValues {
    fileprivate var launchPhoto: @MainActor (PhotoScope, PhotoSource) -> Void {
        get { self[PhotoLauncher.self] }
        set { self[PhotoLauncher.self] = newValue }
    }
}

@MainActor
struct Photo: View {
    let m: FieldModel
    let purpose: PhotoPurpose
    @Environment(\.launchPhoto) private var launch

    var body: some View {
        let scope = PhotoScope(epoch: m.workspace.epoch, route: m.route, purpose: purpose)
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { sources(scope) }
            VStack(spacing: 8) { sources(scope) }
        }.disabled(m.photo.pending)
    }

    @ViewBuilder private func sources(_ scope: PhotoScope) -> some View {
        action(MediaStrings.capture, primary: false) { launch(scope, .camera) }
        action(MediaStrings.choose, primary: false) { launch(scope, .album) }
    }
}

private struct PhotoRequest: Identifiable {
    let id: UUID
    let scope: PhotoScope
    let source: PhotoSource

    @MainActor func current(_ m: FieldModel) -> Bool {
        m.signedIn && m.workspace.signedIn && !m.locked && !m.workspace.updateRequired
            && m.workspace.epoch == scope.epoch && m.route == scope.route && m.photo.matches(id, scope)
    }
}

// The card or form that launched the picker can disappear during a refresh.
// Keep the presentation and its original destination above those views.
@MainActor
struct PhotoPresentation: ViewModifier {
    let m: FieldModel
    @State private var source = PhotoSource.album

    private var request: PhotoRequest? {
        guard let id = m.photo.token, let scope = m.photo.scope else { return nil }
        return PhotoRequest(id: id, scope: scope, source: source)
    }

    func body(content: Content) -> some View {
        let item = request
        let current = item?.current(m)
        let selection = Binding<PhotoRequest?>(
            get: { current == true ? item : nil },
            set: { next in
                if next == nil, let item { m.photo = m.photo.discard(item.id, item.scope) }
            })
        content.environment(\.launchPhoto, begin)
            .fullScreenCover(item: selection) { item in
                PhotoCapture(m: m, request: item).interactiveDismissDisabled()
            }
            .onChange(of: current, initial: true) { _, valid in
                if valid == false, let item { m.photo = m.photo.discard(item.id, item.scope) }
            }
    }

    private func begin(_ scope: PhotoScope, _ source: PhotoSource) {
        guard !m.busy, !m.photo.pending, m.signedIn, m.workspace.signedIn,
            !m.locked, !m.workspace.updateRequired, m.workspace.epoch == scope.epoch, m.route == scope.route
        else { return }
        self.source = source
        m.error = ""
        m.photo = m.photo.begin(scope)
    }
}

@MainActor
private struct PhotoCapture: View {
    let m: FieldModel
    let request: PhotoRequest
    @Environment(\.scenePhase) private var phase
    @State private var cameraReady = false
    @State private var loading = false
    @State private var transfer: Progress?

    var body: some View {
        ZStack {
            if !request.current(m) {
                Color.white
            } else if let bytes = m.photo.preview {
                PhotoPreview(m: m, request: request, bytes: bytes)
            } else if !loading && (request.source == .album || cameraReady) {
                PhotoPicker(source: request.source, picked: picked).ignoresSafeArea()
            } else {
                VStack(spacing: 20) {
                    ProgressView(loading ? MediaStrings.preparing : MediaStrings.cameraCheck)
                    action(CommonStrings.cancel, primary: false) { finish(nil) }
                }.padding(20)
            }
        }.overlay { if phase != .active { Color.white.ignoresSafeArea() } }
            .onDisappear { transfer?.cancel() }
            .task {
                guard request.source == .camera, request.current(m), !m.photo.hasPreview else { return }
                guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
                    finish(nil, MediaStrings.cameraUnavailable)
                    return
                }
                let granted = await AVCaptureDevice.requestAccess(for: .video)
                guard !Task.isCancelled, request.current(m) else { return }
                if granted {
                    cameraReady = true
                } else {
                    finish(
                        nil, MediaStrings.cameraOff)
                }
            }
    }

    private func picked(_ result: PhotoPicker.Selection) {
        guard request.current(m), !m.photo.hasPreview, !loading else { return }
        loading = true
        switch result {
        case .cancel: finish(nil)
        case .camera(let original):
            Task {
                let bytes = await Task.detached(priority: .userInitiated) { original.flatMap(cameraData) }.value
                prepared(bytes)
            }
        case .album(let provider):
            transfer = provider.loadTransferable(type: AlbumCapture.self) { result in
                let bytes = try? result.get().bytes
                Task { @MainActor in prepared(bytes) }
            }
        }
    }

    private func prepared(_ bytes: Data?) {
        finish(bytes, bytes == nil ? MediaStrings.cannotOpen : "")
    }

    private func finish(_ bytes: Data?, _ message: String = "") {
        guard request.current(m), !m.photo.hasPreview else { return }
        if bytes == nil { transfer?.cancel() }
        transfer = nil
        m.photo = m.photo.complete(request.id, request.scope, bytes)
        if !message.isEmpty { m.error = message }
    }
}

private struct PhotoPicker: UIViewControllerRepresentable {
    enum Selection {
        case camera(UIImage?)
        case album(NSItemProvider)
        case cancel
    }
    let source: PhotoSource
    let picked: @MainActor (Selection) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIViewController(context: Context) -> UIViewController {
        if source == .camera {
            let picker = UIImagePickerController()
            picker.sourceType = .camera
            picker.delegate = context.coordinator
            return picker
        }
        var config = PHPickerConfiguration()
        config.filter = .images
        config.selectionLimit = 1
        config.preferredAssetRepresentationMode = .current
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ picker: UIViewController, context: Context) {}

    @MainActor
    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate,
        PHPickerViewControllerDelegate
    {
        let parent: PhotoPicker
        init(_ parent: PhotoPicker) { self.parent = parent }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { parent.picked(.cancel) }
        func imagePickerController(
            _ picker: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            parent.picked(.camera(info[.originalImage] as? UIImage))
        }
        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            if let first = results.first {
                parent.picked(.album(first.itemProvider))
            } else {
                parent.picked(.cancel)
            }
        }
    }
}

@MainActor
private struct PhotoPreview: View {
    let m: FieldModel
    let request: PhotoRequest
    let bytes: Data
    @State private var image: UIImage?
    @State private var failed = false

    private var title: String {
        switch request.scope.purpose {
        case .issue: return MediaStrings.issue
        case .nameplate: return MediaStrings.nameplatePhoto
        case .visit(let source): return source.seq == nil ? MediaStrings.visit : MediaStrings.answer
        }
    }

    private var staleMessage: String? {
        let scope = request.scope
        guard case .visit(let source) = scope.purpose, !m.busy else { return nil }
        let visit = m.workspace.displayVisit(m.record)
        let current = scope.currentDestination(m.currentWork, visit, m.user.id, m.workspace.queue)
        if current == source { return nil }
        return source.seq == nil ? MediaStrings.checkJob : MediaStrings.stepChanged
    }

    var body: some View {
        let message = staleMessage
        ScrollView {
            VStack(spacing: 16) {
                heading(title)
                if let image {
                    Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: 420)
                        .clipShape(RoundedRectangle(cornerRadius: 16)).accessibilityLabel(MediaStrings.review)
                } else if failed {
                    warning(MediaStrings.invalidPhoto)
                } else {
                    ProgressView(MediaStrings.preparing)
                }
                if !m.error.isEmpty { warning(m.error, danger: true) }
                if m.busy && request.scope.purpose == .nameplate && !m.transferProgress.isEmpty {
                    ProgressView(m.transferProgress)
                    action(CommonStrings.cancelScan, primary: false) { m.stopTransfer() }
                } else if m.busy {
                    ProgressView(MediaStrings.wait)
                } else if let message, m.error.isEmpty {
                    warning(message)
                }
                let note = message == nil && request.scope.purpose.isVisitNote ? m.field("note") : ""
                let offer = validVisitCaption(note)
                if offer {
                    panel {
                        kicker(MediaStrings.note)
                        copy(note, .ink)
                        copy(MediaStrings.captionClearsDraft)
                        action(MediaStrings.useCaption, primary: false, enabled: image != nil && !m.busy) {
                            if request.current(m) { m.usePhoto(caption: note) }
                        }
                    }
                } else if !note.isEmpty {
                    copy(MediaStrings.captionLimit)
                }
                action(
                    offer ? MediaStrings.photoOnly : MediaStrings.usePhoto,
                    enabled: image != nil && !m.busy && message == nil
                ) {
                    if request.current(m) { m.usePhoto() }
                }
                action(MediaStrings.discardPhoto, primary: false, enabled: !m.busy) {
                    if request.current(m) { m.discardPhoto() }
                }
            }.padding(20)
        }.task {
            let data = bytes
            let decoded = await Task.detached(priority: .userInitiated) {
                thumbnail(CGImageSourceCreateWithData(data as CFData, nil), edge: photoEdge)
            }.value
            guard !Task.isCancelled, request.current(m) else { return }
            if let decoded { image = UIImage(cgImage: decoded) } else { failed = true }
        }
    }
}

struct MediaImage: View {
    let workspace: Workspace
    let id: String
    let address: String
    var manual = false
    var local = false
    var queued: Record? = nil
    var plate: UnitApproval? = nil
    var queuedState: ((Bool) -> Void)? = nil
    var draft: PhotoGallery? = nil
    @State private var selection: PhotoGallery?
    @State private var image: UIImage?
    @State private var failure = false
    @State private var open = false
    var body: some View {
        Group {
            if let image {
                Button {
                    selection = draft
                    open = true
                } label: {
                    Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: draft == nil ? 420 : 196)
                        .clipShape(RoundedRectangle(cornerRadius: 16))
                }.accessibilityLabel(draft.map { MediaStrings.open($0.label) } ?? MediaStrings.openFull)
                    .fullScreenCover(isPresented: $open) {
                        if let selection {
                            EvidenceViewer(workspace: workspace, source: selection) { open = false }
                        } else {
                            ImageViewer(image: image) { open = false }
                                .modifier(PhotoBackdrop())
                        }
                    }
            } else if failure {
                copy(
                    plate != nil
                        ? MediaStrings.nameplateUnavailable
                        : queued != nil
                            ? MediaStrings.savedUnavailable
                            : draft == nil
                                ? MediaStrings.reconnect
                                : MediaStrings.unavailableDraft)
            } else {
                ProgressView()
            }
        }.task(id: id + "|" + address) {
            image = nil
            failure = false
            do {
                let bytes: Data
                if let draft {
                    bytes = try workspace.draftImage(draft.entries[draft.index])
                } else if local {
                    guard let data = try workspace.stagedMedia(id) else {
                        failure = true
                        return
                    }
                    bytes = data
                } else if let plate {
                    guard let data = try workspace.reviewPlate(plate) else {
                        failure = true
                        return
                    }
                    bytes = data
                } else if let queued {
                    guard let data = try workspace.capture(queued) else {
                        queuedState?(false)
                        failure = true
                        return
                    }
                    bytes = data
                } else if manual {
                    bytes = try await workspace.manuals.image(id, address, workspace)
                } else {
                    bytes = try await workspace.image(address)
                }
                try Task.checkCancellation()
                let edge = manual ? 3072 : photoEdge
                let decoded = await Task.detached(priority: .userInitiated) {
                    thumbnail(CGImageSourceCreateWithData(bytes as CFData, nil), edge: edge)
                }.value
                try Task.checkCancellation()
                if let decoded {
                    image = UIImage(cgImage: decoded)
                    if queued != nil { queuedState?(true) }
                } else {
                    failure = true
                }
            } catch { if !Task.isCancelled { failure = true } }
        }
    }
}

// Scope light system indicators and the privacy cover to the presented photo.
// Dismissing the viewer restores the light field workspace.
private struct PhotoBackdrop: ViewModifier {
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content.foregroundStyle(.white).tint(.white)
            .background(Color.navy.ignoresSafeArea())
            .overlay { if phase != .active { Color.white.ignoresSafeArea() } }
            .preferredColorScheme(.dark)
    }
}

extension View {
    fileprivate func photoControlEnabled(_ enabled: Bool) -> some View {
        // PhotoBackdrop's white foreground also applies to disabled controls.
        disabled(!enabled).opacity(enabled ? 1 : 0.5)
    }
}

private struct ImageViewer: View {
    let image: UIImage
    let close: () -> Void
    private let maximumZoom: CGFloat = 6
    @State private var zoom: CGFloat = 1
    @State private var initialZoom: CGFloat = 1
    @State private var offset = CGSize.zero
    @State private var initialOffset = CGSize.zero

    private func bounded(_ proposed: CGSize, _ scale: CGFloat, _ view: CGSize) -> CGSize {
        let x = photoPanLimit(image.size.width, image.size.height, view.width, view.height, scale)
        let y = photoPanLimit(image.size.height, image.size.width, view.height, view.width, scale)
        return CGSize(width: max(-x, min(x, proposed.width)), height: max(-y, min(y, proposed.height)))
    }

    private func changeZoom(_ value: CGFloat) {
        zoom = max(1, min(value, maximumZoom))
        initialZoom = zoom
        offset = .zero
        initialOffset = .zero
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button {
                    changeZoom(1)
                } label: {
                    Text(MediaStrings.reset).fieldTapTarget(minWidth: 64)
                }
                .photoControlEnabled(zoom > 1)
                Spacer(minLength: 0)
                Button {
                    changeZoom(zoom / 1.5)
                } label: {
                    Image(systemName: "minus.magnifyingglass").fieldTapTarget()
                }
                .accessibilityLabel(MediaStrings.zoomOut)
                .photoControlEnabled(zoom > 1)
                Button {
                    changeZoom(zoom * 1.5)
                } label: {
                    Image(systemName: "plus.magnifyingglass").fieldTapTarget()
                }
                .accessibilityLabel(MediaStrings.zoomIn)
                .photoControlEnabled(zoom < maximumZoom)
                Spacer(minLength: 0)
                Button(action: close) { Text(CommonStrings.done).fieldTapTarget(minWidth: 64) }
            }
            .lineLimit(1).minimumScaleFactor(0.75)
            .dynamicTypeSize(...DynamicTypeSize.accessibility3)
            .padding(.horizontal, 12).foregroundStyle(.white)
            GeometryReader { proxy in
                let view = proxy.size
                Image(uiImage: image).resizable().scaledToFit()
                    .frame(width: view.width, height: view.height)
                    .scaleEffect(zoom).offset(offset)
                    .frame(width: view.width, height: view.height).clipped().contentShape(Rectangle())
                    .accessibilityLabel(MediaStrings.zoomHint)
                    .gesture(
                        MagnifyGesture().onChanged { event in
                            zoom = min(maximumZoom, max(1, initialZoom * event.magnification))
                            offset = bounded(offset, zoom, view)
                        }.onEnded { _ in
                            initialZoom = zoom
                            initialOffset = offset
                        }
                    )
                    .simultaneousGesture(
                        DragGesture().onChanged { event in
                            let next = CGSize(
                                width: initialOffset.width + event.translation.width,
                                height: initialOffset.height + event.translation.height)
                            offset = bounded(next, zoom, view)
                        }.onEnded { _ in initialOffset = offset }
                    )
                    .onTapGesture(count: 2) { point in
                        changeZoom(zoom > 1 ? 1 : 2.5)
                        offset = bounded(
                            CGSize(
                                width: (view.width / 2 - point.x) * (zoom - 1),
                                height: (view.height / 2 - point.y) * (zoom - 1)), zoom, view)
                        initialOffset = offset
                    }
            }
        }
    }
}

struct EvidenceViewer: View {
    let workspace: Workspace
    let source: PhotoGallery
    let close: () -> Void
    @State private var selected: Int?

    private func move(from index: Int, by offset: Int) {
        guard (selected ?? source.index) == index, source.entries.indices.contains(index + offset) else { return }
        selected = index + offset
    }

    private func arrow(_ symbol: String, label: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).frame(width: 52, height: 52)
        }
        .accessibilityLabel(label)
        .photoControlEnabled(enabled)
    }

    var body: some View {
        let index = selected ?? source.index
        let entry = source.entries[index]
        VStack(spacing: 0) {
            EvidencePage(workspace: workspace, entry: entry, close: close)
                .id(entry.key).frame(maxWidth: .infinity, maxHeight: .infinity)
            HStack {
                if source.entries.count > 1 {
                    arrow("chevron.left", label: MediaStrings.previous, enabled: index > 0) {
                        move(from: index, by: -1)
                    }
                }
                let label =
                    source.entries.count > 1
                    ? MediaStrings.title(source.title, index + 1, source.entries.count) : source.title
                ViewThatFits(in: .horizontal) {
                    Text(label).fixedSize()
                    if source.entries.count > 1 {
                        Text(MediaStrings.title(source.title, index + 1, source.entries.count, stacked: true))
                            .lineLimit(2).minimumScaleFactor(0.75)
                            .accessibilityLabel(label)
                    }
                }
                .font(.headline).frame(maxWidth: .infinity).multilineTextAlignment(.center)
                .onChange(of: index) { _, _ in
                    UIAccessibility.post(notification: .pageScrolled, argument: label)
                }
                if source.entries.count > 1 {
                    arrow("chevron.right", label: MediaStrings.next, enabled: index + 1 < source.entries.count) {
                        move(from: index, by: 1)
                    }
                }
            }.dynamicTypeSize(...DynamicTypeSize.accessibility3).padding(8)
        }.modifier(PhotoBackdrop())
    }
}

private struct EvidencePage: View {
    let workspace: Workspace
    let entry: PhotoEntry
    let close: () -> Void
    @State private var image: UIImage?
    @State private var failure = ""
    @State private var attempt = 0
    @State private var wait = 0

    var body: some View {
        Group {
            if let image {
                ImageViewer(image: image, close: close)
            } else {
                VStack(spacing: 20) {
                    HStack {
                        Spacer()
                        Button(action: close) { Text(CommonStrings.done).fieldTapTarget(minWidth: 70) }
                    }
                    Spacer()
                    if failure.isEmpty {
                        ProgressView(MediaStrings.opening).tint(.white)
                    } else {
                        copy(failure, .white)
                        action(
                            wait > 0 ? CommonStrings.retryIn(wait) : CommonStrings.tryAgain, primary: false,
                            enabled: wait == 0
                        ) {
                            failure = ""
                            attempt += 1
                        }
                    }
                    Spacer()
                }.padding(16)
            }
        }.task(id: attempt) {
            do {
                let bytes: Data
                if entry.draft != nil {
                    bytes = try workspace.draftImage(entry)
                } else if !entry.change.isEmpty, let row = workspace.queue.first(where: { $0.id == entry.change }) {
                    guard let local = try workspace.capture(row) else {
                        throw ServiceError(MediaStrings.localMissing)
                    }
                    bytes = local
                } else {
                    bytes = try await workspace.image(entry.address)
                }
                let raw = await Task.detached(priority: .userInitiated) {
                    thumbnail(CGImageSourceCreateWithData(bytes as CFData, nil), edge: photoEdge)
                }.value
                try Task.checkCancellation()
                guard let raw else { throw ServiceError(MediaStrings.photoFailed) }
                image = UIImage(cgImage: raw)
            } catch {
                guard !Task.isCancelled else { return }
                let issue = error as? ServiceError
                wait = issue?.retryAfter ?? 0
                failure =
                    wait > 0
                    ? MediaStrings.retryLater
                    : issue?.message ?? MediaStrings.connectToOpen
                let until = Date().addingTimeInterval(Double(wait))
                while wait > 0 && !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(1))
                    wait = max(0, Int(ceil(until.timeIntervalSinceNow)))
                }
            }
        }
    }
}
