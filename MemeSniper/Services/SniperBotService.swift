import SwiftUI
import Observation

struct BotActivity: Identifiable {
    enum Kind {
        case entry, exit, blocked, info, error

        var icon: String {
            switch self {
            case .entry: return "arrow.down.right.circle.fill"
            case .exit: return "arrow.up.right.circle.fill"
            case .blocked: return "hand.raised.fill"
            case .info: return "info.circle"
            case .error: return "exclamationmark.triangle.fill"
            }
        }

        var color: Color {
            switch self {
            case .entry: return Theme.green
            case .exit: return Theme.blue
            case .blocked: return Theme.amber
            case .info: return Theme.textSecondary
            case .error: return Theme.red
            }
        }
    }

    let id = UUID()
    let date: Date
    let kind: Kind
    let text: String
}

/// State of the sniper bot: running flag, mode, statistics and activity log.
/// The decision logic is `StrategyEngine`; order execution is `PaperTradingEngine` or `LiveTradingService`.
@MainActor
@Observable
final class SniperBotService {
    private(set) var isRunning = false
    private(set) var mode: TradingMode = .paper
    private(set) var startedAt: Date?
    private(set) var activity: [BotActivity] = []
    private(set) var lastEvaluation: StrategyEvaluation?
    private(set) var lastCycleAt: Date?
    private(set) var cycles = 0
    private(set) var entries = 0
    private(set) var exits = 0
    @ObservationIgnored var dailyLimitNotifiedDay: Date?
    @ObservationIgnored var lastLiveCycle = Date.distantPast

    func start(mode: TradingMode, now: Date = Date()) {
        isRunning = true
        self.mode = mode
        startedAt = now
        cycles = 0
        entries = 0
        exits = 0
        log(.info, "Bot started in \(mode.title) mode")
    }

    func stop(reason: String = "Stopped by user") {
        guard isRunning else { return }
        isRunning = false
        startedAt = nil
        log(.info, reason)
    }

    func recordCycle(_ evaluation: StrategyEvaluation, at now: Date) {
        lastEvaluation = evaluation
        lastCycleAt = now
        cycles += 1
    }

    func countEntry() { entries += 1 }
    func countExit() { exits += 1 }

    func log(_ kind: BotActivity.Kind, _ text: String) {
        activity.insert(BotActivity(date: Date(), kind: kind, text: text), at: 0)
        if activity.count > 150 { activity.removeLast(activity.count - 150) }
    }

    func clearLog() { activity.removeAll() }
}
