import SwiftUI
import PhotosUI
import AVFoundation

struct Photo: View {
    let onPhoto: (Data) -> Void
    @State private var camera = false
    @State private var item: PhotosPickerItem?
    @State private var preview: UIImage?
    @State private var failure = ""

    var body: some View {
        if let preview {
            Image(uiImage:preview).resizable().scaledToFit().frame(maxHeight:320).clipShape(RoundedRectangle(cornerRadius:16))
            action("Use photo") {
                let ratio = min(1,2200/max(preview.size.width,preview.size.height))
                let size = CGSize(width:preview.size.width*ratio,height:preview.size.height*ratio)
                let format = UIGraphicsImageRendererFormat()
                format.scale = 1
                format.opaque = true
                let stripped = UIGraphicsImageRenderer(size:size,format:format).image { _ in
                    preview.draw(in:CGRect(origin:.zero,size:size))
                }
                guard let data = stripped.jpegData(compressionQuality:0.87) else { failure = "Couldn’t open photo."; return }
                self.preview = nil
                item = nil
                onPhoto(data)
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
                }.fullScreenCover(isPresented:$camera) { Camera(preview:$preview).ignoresSafeArea() }
                PhotosPicker(selection:$item,matching:.images) {
                    Text("Choose photo").font(.custom("Geist-SemiBold",size:17)).foregroundStyle(Color.cobalt)
                        .multilineTextAlignment(.center).padding(10).frame(maxWidth:.infinity,minHeight:50)
                        .background(Color.sky,in:RoundedRectangle(cornerRadius:16))
                }.onChange(of:item) { _,next in
                    guard let next else { return }
                    Task {
                        if let data = try? await next.loadTransferable(type:Data.self), let image = UIImage(data:data) {
                            preview = image; failure = ""
                        } else { failure = "Couldn’t open photo. Choose another or type the details." }
                    }
                }
            }
        }
        if !failure.isEmpty { warning(failure) }
    }
}

private struct Camera: UIViewControllerRepresentable {
    @Binding var preview: UIImage?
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
            parent.preview = info[.originalImage] as? UIImage
            parent.dismiss()
        }
    }
}

struct MediaImage: View {
    let workspace: Workspace
    let id: String
    let address: String
    var save = true
    var manual = false
    var local = false
    var queued: Record? = nil
    @State private var image: UIImage?
    @State private var failure = false
    @State private var open = false
    @State private var scale: CGFloat = 1
    @State private var savedScale: CGFloat = 1
    @State private var offset = CGSize.zero
    @State private var savedOffset = CGSize.zero

    var body: some View {
        Group {
            if let image {
                Button { open = true } label: {
                    Image(uiImage:image).resizable().scaledToFit().frame(maxHeight:420).clipShape(RoundedRectangle(cornerRadius:16))
                }.accessibilityLabel("Open full image")
                .fullScreenCover(isPresented:$open) {
                    ZStack(alignment:.topTrailing) {
                        Color.navy.ignoresSafeArea()
                        Image(uiImage:image).resizable().scaledToFit().frame(maxWidth:.infinity,maxHeight:.infinity)
                            .scaleEffect(scale).offset(offset)
                            .gesture(MagnifyGesture().onChanged { event in
                                scale = min(6,max(1,savedScale*event.magnification))
                                if scale == 1 { offset = .zero; savedOffset = .zero }
                            }.onEnded { _ in savedScale = scale })
                            .simultaneousGesture(DragGesture().onChanged { event in
                                if scale > 1 { offset = CGSize(width:savedOffset.width+event.translation.width,height:savedOffset.height+event.translation.height) }
                            }.onEnded { _ in savedOffset = offset })
                            .onTapGesture(count:2) { scale = 1; savedScale = 1; offset = .zero; savedOffset = .zero }
                        Button("Done") { open = false }.padding().background(Color.navy).foregroundStyle(.white)
                    }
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
                else { bytes = try await workspace.image(id,address:address,save:save) }
                try Task.checkCancellation()
                image = UIImage(data:bytes)
                failure = image == nil
            } catch { if !Task.isCancelled { failure = true } }
        }
    }
}
