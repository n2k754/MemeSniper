import SwiftUI

struct TokenRoute: Hashable, Identifiable {
    let address: String
    var id: String { address }
}

/// Five tabs kept alive in a TabView whose system bar is hidden behind the custom `BottomNavigation`.
struct RootView: View {
    @Environment(AppState.self) private var app

    var body: some View {
        @Bindable var app = app
        let palette = Palette.of(app.settings.appearance.theme)

        TabView(selection: $app.selectedTab) {
            tab(.home) { DashboardView() }
            tab(.scanner) { ScannerView() }
            tab(.sniper) { SniperView() }
            tab(.positions) { PositionsView() }
            tab(.settings) { SettingsView() }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            BottomNavigation(selection: $app.selectedTab, botRunning: app.bot.isRunning,
                             openPositions: app.portfolio.state.openPositions.count + app.live.ledger.openPositions.count)
        }
        .overlay(alignment: .top) { ToastOverlay() }
        .background(palette.background.ignoresSafeArea())
        .environment(\.palette, palette)
        .environment(\.compact, app.settings.appearance.compact)
        .tint(Theme.green)
        .sheet(item: $app.presentedToken) { route in
            NavigationStack { TokenDetailView(address: route.address) }
                .environment(\.palette, palette)
                .environment(\.compact, app.settings.appearance.compact)
                .presentationDragIndicator(.visible)
        }
        .alert("Storage warning", isPresented: Binding(get: { app.startupWarning != nil && !dismissedWarning },
                                                       set: { if !$0 { dismissedWarning = true } })) {
            Button("OK") { dismissedWarning = true }
        } message: {
            Text(app.startupWarning ?? "")
        }
    }

    @State private var dismissedWarning = false

    private func tab<Content: View>(_ tab: AppTab, @ViewBuilder content: () -> Content) -> some View {
        NavigationStack {
            content()
                .navigationDestination(for: TokenRoute.self) { route in
                    TokenDetailView(address: route.address)
                }
        }
        .tag(tab)
        .toolbar(.hidden, for: .tabBar)
    }
}

/// Top-of-screen toast stack. Tap a token notification to open the token.
struct ToastOverlay: View {
    @Environment(AppState.self) private var app
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(spacing: 6) {
            ForEach(app.notifications.toasts) { toast in
                HStack(spacing: 10) {
                    Image(systemName: toast.kind.icon)
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(toast.kind.color)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(toast.title).font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.textPrimary).lineLimit(1)
                        Text(toast.message).font(.system(size: 11)).foregroundStyle(Theme.textSecondary).lineLimit(2)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(palette.card.opacity(0.98), in: RoundedRectangle(cornerRadius: Theme.corner, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Theme.corner, style: .continuous).stroke(toast.kind.color.opacity(0.4), lineWidth: 0.6))
                .shadow(color: .black.opacity(0.5), radius: 12, y: 4)
                .transition(.move(edge: .top).combined(with: .opacity))
                .onTapGesture {
                    app.notifications.dismiss(toast.id)
                    if let address = toast.tokenAddress { app.presentedToken = TokenRoute(address: address) }
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 4)
    }
}
