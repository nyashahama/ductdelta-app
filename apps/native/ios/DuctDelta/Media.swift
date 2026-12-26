import SwiftUI
import PhotosUI
import AVFoundation
import ImageIO
import CoreTransferable
import UniformTypeIdentifiers

// Decode at display/capture size and apply EXIF orientation (including mirrors)
// before creating a fresh JPEG. No full-resolution album copy is needed.
private func thumbnail(_ source:CGImageSource?,edge:Int) -> CGImage? {
    guard let source else { return nil }
    let options:[CFString:Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways:true,
        kCGImageSourceThumbnailMaxPixelSize:edge,
        kCGImageSourceCreateThumbnailWithTransform:true,
        kCGImageSourceShouldCacheImmediately:true
    ]
    return CGImageSourceCreateThumbnailAtIndex(source,0,options as CFDictionary)
}

private struct AlbumCapture:Transferable {
    let bytes:Data
    static var transferRepresentation:some TransferRepresentation {
        FileRepresentation(importedContentType:.image) { received in
            let source = CGImageSourceCreateWithURL(received.file as CFURL,nil)
            guard let image = thumbnail(source,edge:photoEdge),
                  let encoded = UIImage(cgImage:image).jpegData(compressionQuality:0.85) else {
                throw ServiceError("Couldn’t open photo.")
            }
            return AlbumCapture(bytes:encoded)
        }
    }
}

private func cameraData(_ photo:UIImage) -> Data? {
    let ratio = photoScale(photo.size.width,photo.size.height)
    guard ratio > 0 else { return nil }
    let size = CGSize(width:photo.size.width*ratio,height:photo.size.height*ratio)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    return UIGraphicsImageRenderer(size:size,format:format).jpegData(withCompressionQuality:0.85) { _ in
        photo.draw(in:CGRect(origin:.zero,size:size))
    }
}

struct Photo: View {
    let onPhoto: (Data) -> Void
    @State private var camera = false
    @State private var item: PhotosPickerItem?
    @State private var preview: Data?
    @State private var loading = false
    @State private var failure = ""

    var body: some View {
        if loading { ProgressView("Preparing photo") }
        else if let preview, let image = UIImage(data:preview) {
            Image(uiImage:image).resizable().scaledToFit().frame(maxHeight:320).clipShape(RoundedRectangle(cornerRadius:16))
            action("Use photo") {
                self.preview = nil
                item = nil
                onPhoto(preview)
            }
            action("Discard photo",primary:false) { self.preview = nil; item = nil }
        } else {
            HStack(spacing:8) {
                action("Take photo",primary:false) {
                    failure = ""
                    guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
                        failure = "Camera unavailable. Choose a saved photo or type the details."; return
                    }
                    Task {
                        if await AVCaptureDevice.requestAccess(for:.video) { camera = true }
                        else { failure = "Camera access is off. Choose a photo, type the details or allow access in Settings." }
                    }
                }.fullScreenCover(isPresented:$camera) { Camera(preview:$preview,failure:$failure).ignoresSafeArea() }
                PhotosPicker(selection:$item,matching:.images) {
                    Text("Choose photo").font(.custom("Geist-SemiBold",size:17)).foregroundStyle(Color.onSecondary)
                        .multilineTextAlignment(.center).padding(10).frame(maxWidth:.infinity,minHeight:50)
                        .background(Color.sky,in:RoundedRectangle(cornerRadius:16))
                }.onChange(of:item) { _,next in
                    guard let next else { return }
                    loading = true
                    failure = ""
                    Task { @MainActor in
                        let capture = try? await next.loadTransferable(type:AlbumCapture.self)
                        if next == item {
                            loading = false
                            item = nil
                            if let capture { preview = capture.bytes }
                            else { failure = "Couldn’t open photo. Choose another or type the details." }
                        }
                    }
                }
            }
        }
        if !failure.isEmpty { warning(failure) }
    }
}

private struct Camera: UIViewControllerRepresentable {
    @Binding var preview: Data?
    @Binding var failure:String
    @Environment(\.dismiss) var dismiss
    func makeCoordinator() -> Coordinator { Coordinator(parent:self) }
    func makeUIViewController(context:Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ picker:UIImagePickerController,context:Context) {}
    final class Coordinator: NSObject,UIImagePickerControllerDelegate,UINavigationControllerDelegate {
        let parent: Camera
        init(parent:Camera) { self.parent = parent }
        func imagePickerControllerDidCancel(_ picker:UIImagePickerController) { parent.dismiss() }
        func imagePickerController(_ picker:UIImagePickerController,didFinishPickingMediaWithInfo info:[UIImagePickerController.InfoKey:Any]) {
            if let original = info[.originalImage] as? UIImage, let bytes = cameraData(original) {
                parent.preview = bytes
            } else { parent.failure = "Couldn’t open photo. Choose another or type the details." }
            parent.dismiss()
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
    @State private var image: UIImage?
    @State private var failure = false
    @State private var open = false
    var body: some View {
        Group {
            if let image {
                Button { open = true } label: {
                    Image(uiImage:image).resizable().scaledToFit().frame(maxHeight:420).clipShape(RoundedRectangle(cornerRadius:16))
                }.accessibilityLabel("Open full image")
                .fullScreenCover(isPresented:$open) {
                    ImageViewer(image:image) { open = false }
                }
            } else if failure { copy("Image unavailable. Reconnect and refresh.") }
            else { ProgressView() }
        }.task(id:id+"|"+address) {
            image = nil
            failure = false
            do {
                let bytes:Data
                if local {
                    guard let data = try workspace.stagedMedia(id) else { failure = true; return }
                    bytes = data
                } else if let queued {
                    guard let data = try workspace.capture(queued) else { failure = true; return }
                    bytes = data
                } else if manual { bytes = try await workspace.manuals.image(id,address,workspace) }
                else { bytes = try await workspace.image(address) }
                try Task.checkCancellation()
                let edge = manual ? 3072 : photoEdge
                let decoded = await Task.detached(priority:.userInitiated) {
                    thumbnail(CGImageSourceCreateWithData(bytes as CFData,nil),edge:edge)
                }.value
                try Task.checkCancellation()
                if let decoded { image = UIImage(cgImage:decoded) }
                else { failure = true }
            } catch { if !Task.isCancelled { failure = true } }
        }
    }
}

private struct ImageViewer:View {
    let image:UIImage
    let close:()->Void
    @State private var zoom:CGFloat = 1
    @State private var initialZoom:CGFloat = 1
    @State private var offset = CGSize.zero
    @State private var initialOffset = CGSize.zero

    private func bounded(_ proposed:CGSize,_ scale:CGFloat,_ view:CGSize) -> CGSize {
        let x = photoPanLimit(image.size.width,image.size.height,view.width,view.height,scale)
        let y = photoPanLimit(image.size.height,image.size.width,view.height,view.width,scale)
        return CGSize(width:max(-x,min(x,proposed.width)),height:max(-y,min(y,proposed.height)))
    }

    private func changeZoom(_ value:CGFloat) {
        zoom = max(1,min(value,6))
        initialZoom = zoom
        offset = .zero
        initialOffset = .zero
    }

    var body:some View {
        VStack(spacing:0) {
            HStack {
                Button("Reset") { changeZoom(1) }.frame(minWidth:64,minHeight:48)
                Spacer()
                Button { changeZoom(zoom / 1.5) } label: { Image(systemName:"minus.magnifyingglass").frame(width:48,height:48) }
                    .accessibilityLabel("Zoom out")
                Button { changeZoom(zoom * 1.5) } label: { Image(systemName:"plus.magnifyingglass").frame(width:48,height:48) }
                    .accessibilityLabel("Zoom in")
                Spacer()
                Button("Done",action:close).frame(minWidth:64,minHeight:48)
            }.padding(.horizontal,12).foregroundStyle(.white)
            GeometryReader { proxy in
                let view = proxy.size
                Image(uiImage:image).resizable().scaledToFit()
                    .frame(width:view.width,height:view.height)
                    .scaleEffect(zoom).offset(offset)
                    .frame(width:view.width,height:view.height).clipped().contentShape(Rectangle())
                    .accessibilityLabel("Pinch or double tap to zoom")
                    .gesture(MagnifyGesture().onChanged { event in
                        zoom = min(6,max(1,initialZoom * event.magnification))
                        offset = bounded(offset,zoom,view)
                    }.onEnded { _ in initialZoom = zoom; initialOffset = offset })
                    .simultaneousGesture(DragGesture().onChanged { event in
                        let next = CGSize(width:initialOffset.width+event.translation.width,height:initialOffset.height+event.translation.height)
                        offset = bounded(next,zoom,view)
                    }.onEnded { _ in initialOffset = offset })
                    .onTapGesture(count:2) { point in
                        changeZoom(zoom > 1 ? 1 : 2.5)
                        offset = bounded(CGSize(width:(view.width/2 - point.x)*(zoom-1),height:(view.height/2 - point.y)*(zoom-1)),zoom,view)
                        initialOffset = offset
                    }
            }
        }.background(Color.navy.ignoresSafeArea())
    }
}

struct EvidenceViewer:View {
    let workspace:Workspace
    let source:PhotoGallery
    let close:()->Void
    @State private var selected:Int?
    @Environment(\.scenePhase) private var phase

    var body:some View {
        let index = selected ?? source.index
        let entry = source.entries[index]
        VStack(spacing:0) {
            EvidencePage(workspace:workspace,entry:entry,close:close)
                .id(entry.address).frame(maxWidth:.infinity,maxHeight:.infinity)
            HStack {
                if source.entries.count > 1 {
                    Button { selected = index-1 } label: { Image(systemName:"chevron.left").frame(width:52,height:52) }
                        .accessibilityLabel("Previous photo").disabled(index == 0)
                }
                let label = source.entries.count > 1 ? "\(source.title) \(index+1) of \(source.entries.count)" : source.title
                Text(label).font(.headline).frame(maxWidth:.infinity).multilineTextAlignment(.center)
                if source.entries.count > 1 {
                    Button { selected = index+1 } label: { Image(systemName:"chevron.right").frame(width:52,height:52) }
                        .accessibilityLabel("Next photo").disabled(index+1 == source.entries.count)
                }
            }.padding(8)
        }.foregroundStyle(.white).tint(.white).background(Color.navy.ignoresSafeArea())
            .overlay { if phase != .active { Color.white.ignoresSafeArea() } }
    }
}

private struct EvidencePage:View {
    let workspace:Workspace
    let entry:PhotoEntry
    let close:()->Void
    @State private var image:UIImage?
    @State private var failure = ""
    @State private var attempt = 0
    @State private var wait = 0

    var body:some View {
        Group {
            if let image { ImageViewer(image:image,close:close) }
            else {
                VStack(spacing:20) {
                    HStack { Spacer(); Button("Done",action:close).frame(minWidth:70,minHeight:48) }
                    Spacer()
                    if failure.isEmpty { ProgressView("Opening photo").tint(.white) }
                    else {
                        copy(failure,.white)
                        action(wait > 0 ? "Retry in \(wait) s" : "Try again",primary:false,enabled:wait == 0) {
                            failure = ""
                            attempt += 1
                        }
                    }
                    Spacer()
                }.padding(16)
            }
        }.task(id:attempt) {
            do {
                let bytes:Data
                if !entry.change.isEmpty, let row = workspace.queue.first(where:{ $0.id == entry.change }) {
                    guard let local = try workspace.capture(row) else { throw ServiceError("This local photo is unavailable.") }
                    bytes = local
                } else { bytes = try await workspace.image(entry.address) }
                let raw = await Task.detached(priority:.userInitiated) {
                    thumbnail(CGImageSourceCreateWithData(bytes as CFData,nil),edge:photoEdge)
                }.value
                try Task.checkCancellation()
                guard let raw else { throw ServiceError("Couldn’t open this photo.") }
                image = UIImage(cgImage:raw)
            } catch {
                guard !Task.isCancelled else { return }
                let issue = error as? ServiceError
                wait = issue?.retryAfter ?? 0
                failure = wait > 0 ? "The service asked us to wait." : issue?.message ?? "Connect to the internet to open this photo."
                let until = Date().addingTimeInterval(Double(wait))
                while wait > 0 && !Task.isCancelled {
                    try? await Task.sleep(for:.seconds(1))
                    wait = max(0,Int(ceil(until.timeIntervalSinceNow)))
                }
            }
        }
    }
}
