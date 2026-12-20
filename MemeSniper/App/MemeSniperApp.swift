import SwiftUI

@main
struct MemeSniperApp: App {
    @State private var app = AppState()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(app)
                .preferredColorScheme(.dark)
                .task { app.start() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { app.didEnterBackground() }
        }
    }
}
