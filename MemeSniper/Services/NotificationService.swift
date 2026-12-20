import SwiftUI
import Observation

struct AppNotification: Identifiable, Equatable {
    enum Kind: String {
        case newToken, positionOpened, takeProfit, stopLoss, positionClosed, dailyLossLimit
        case botStarted, botStopped, liveTrade, error, info

        var icon: String {
            switch self {
            case .newToken: return "sparkles"
            case .positionOpened: return "arrow.down.circle.fill"
            case .takeProfit: return "target"
            case .stopLoss: return "shield.lefthalf.filled"
            case .positionClosed: return "checkmark.circle.fill"
            case .dailyLossLimit: return "exclamationmark.octagon.fill"
            case .botStarted: return "play.circle.fill"
            case .botStopped: return "stop.circle.fill"
            case .liveTrade: return "bolt.circle.fill"
            case .error: return "xmark.octagon.fill"
            case .info: return "info.circle.fill"
            }
        }

        var color: Color {
            switch self {
            case .newToken: return Theme.blue
            case .positionOpened, .takeProfit, .botStarted: return Theme.green
            case .stopLoss, .dailyLossLimit, .error, .botStopped: return Theme.red
            case .liveTrade: return Theme.amber
            case .positionClosed, .info: return Theme.textSecondary
            }
        }
    }

    let id = UUID()
    let date: Date
    let kind: Kind
    let title: String
    let message: String
    var tokenAddress: String?
}

/// In-app notifications: a short-lived toast stack plus a history list.
@MainActor
@Observable
final class NotificationService {
    private(set) var toasts: [AppNotification] = []
    private(set) var history: [AppNotification] = []
    private(set) var unreadCount = 0

    /// Toggles for noisy kinds.
    var showNewTokenToasts = true

    func post(_ kind: AppNotification.Kind, title: String, message: String, tokenAddress: String? = nil, toast: Bool = true) {
        let n = AppNotification(date: Date(), kind: kind, title: title, message: message, tokenAddress: tokenAddress)
        history.insert(n, at: 0)
        if history.count > 200 { history.removeLast(history.count - 200) }
        unreadCount += 1
        guard toast, kind != .newToken || showNewTokenToasts else { return }
        withAnimation(.spring(response: 0.35, dampingFraction: 0.85)) {
            toasts.append(n)
            if toasts.count > 3 { toasts.removeFirst(toasts.count - 3) }
        }
        let id = n.id
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 3_500_000_000)
            self?.dismiss(id)
        }
    }

    func dismiss(_ id: UUID) {
        withAnimation(.easeOut(duration: 0.25)) { toasts.removeAll { $0.id == id } }
    }

    func markAllRead() { unreadCount = 0 }

    func clearHistory() {
        history.removeAll()
        unreadCount = 0
    }
}
