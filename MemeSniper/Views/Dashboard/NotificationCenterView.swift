import SwiftUI

/// History of in-app notifications.
struct NotificationCenterView: View {
    @Environment(AppState.self) private var app
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let palette = Palette.of(app.settings.appearance.theme)
        NavigationStack {
            ScrollView {
                LazyVStack(spacing: 0) {
                    if app.notifications.history.isEmpty {
                        EmptyStateView(icon: "bell.slash", title: "No notifications", message: "Bot events, trades and new tokens appear here.")
                    }
                    ForEach(app.notifications.history) { n in
                        HStack(alignment: .top, spacing: 10) {
                            Image(systemName: n.kind.icon).font(.system(size: 15)).foregroundStyle(n.kind.color).frame(width: 22)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(n.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.textPrimary)
                                Text(n.message).font(.system(size: 11)).foregroundStyle(Theme.textSecondary)
                            }
                            Spacer()
                            Text(n.date, style: .time).font(.num(10, .regular)).foregroundStyle(Theme.textTertiary)
                        }
                        .padding(.vertical, 10)
                        .padding(.horizontal, 14)
                        Rectangle().fill(palette.border).frame(height: 0.5).padding(.leading, 46)
                    }
                }
            }
            .background(palette.background.ignoresSafeArea())
            .navigationTitle("Notifications")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(palette.backgroundSecondary, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Clear") { app.notifications.clearHistory() }.disabled(app.notifications.history.isEmpty)
                }
                ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() } }
            }
        }
        .onAppear { app.notifications.markAllRead() }
        .presentationDragIndicator(.visible)
    }
}
