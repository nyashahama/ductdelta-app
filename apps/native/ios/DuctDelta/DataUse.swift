import SwiftUI

/// The same bundled text is available before sign-in and from App details.
struct DataUse: View {
    @State private var reading = false
    private static let sections: [[String]] = {
        guard let url = Bundle.main.url(forResource: "data-use", withExtension: "txt"),
            let text = try? String(contentsOf: url, encoding: .utf8)
        else { return [] }
        return text.components(separatedBy: "\n\n").map {
            $0.split(separator: "\n").map(String.init)
        }.filter { $0.count == 2 }
    }()

    var body: some View {
        link("Data & privacy", "hand.raised") { reading = true }
            .sheet(isPresented: $reading) {
                VStack(spacing: 12) {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 20) {
                            heading("Data & privacy", 26)
                            if Self.sections.isEmpty {
                                copy("Contact your company administrator about your work data.")
                            }
                            ForEach(Self.sections.indices, id: \.self) { index in
                                VStack(alignment: .leading, spacing: 6) {
                                    heading(Self.sections[index][0], 19)
                                    copy(Self.sections[index][1])
                                }
                            }
                        }.padding(.horizontal, 20).padding(.vertical, 24)
                    }
                    action("Done") { reading = false }.padding(.horizontal, 20).padding(.bottom, 12)
                }.presentationDragIndicator(.visible)
            }
    }
}
