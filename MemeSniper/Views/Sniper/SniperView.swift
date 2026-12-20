import SwiftUI

struct SniperView: View {
    @Environment(AppState.self) private var app
    @Environment(\.palette) private var palette
    @State private var mode: TradingMode = .paper
    @State private var starting = false

    var body: some View {
        @Bindable var app = app
        let now = Date()
        let metrics = app.portfolio.metrics(prices: app.market.prices, now: now)

        ScrollView {
            VStack(spacing: 14) {
                ScreenHeader(title: "SNIPER", subtitle: "Automated strategy engine") {
                    StatusPill(text: app.bot.isRunning ? "RUNNING" : "IDLE", color: app.bot.isRunning ? Theme.green : Theme.textTertiary,
                               pulsing: app.bot.isRunning)
                }
                controlCard(now: now)
                riskCard(metrics)
                presets
                strategySections(app: $app)
                activityLog
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 16)
        }
        .screenBackground(palette)
        .toolbar(.hidden, for: .navigationBar)
        .onAppear { if app.bot.isRunning { mode = app.bot.mode } }
    }

    // MARK: Control

    private func controlCard(now: Date) -> some View {
        let running = app.bot.isRunning
        return VStack(spacing: 12) {
            if !running {
                SegmentedTabs(options: [(TradingMode.paper, "PAPER · VIRTUAL SOL"), (TradingMode.live, "LIVE · REAL SOL")], selection: $mode)
                if mode == .live, let blocker = app.botStartBlocker(mode: .live) {
                    Label(blocker, systemImage: "lock.fill").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.amber)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }

            Button {
                if running {
                    app.stopBot()
                } else {
                    starting = true
                    Task {
                        await app.startBot(mode: mode)
                        starting = false
                    }
                }
            } label: {
                ZStack {
                    Circle()
                        .stroke(running ? Theme.green.opacity(0.25) : palette.border, lineWidth: 10)
                    Circle()
                        .fill(running ? Theme.red.opacity(0.14) : (mode == .live ? Theme.red.opacity(0.14) : Theme.green.opacity(0.14)))
                        .padding(10)
                    VStack(spacing: 4) {
                        if starting {
                            ProgressView()
                        } else {
                            Image(systemName: running ? "stop.fill" : "play.fill").font(.system(size: 26, weight: .black))
                        }
                        Text(running ? "STOP" : "START").font(.system(size: 18, weight: .black)).tracking(2)
                        if !running && mode == .live { Text("REAL SOL").font(.system(size: 9, weight: .heavy)).tracking(1) }
                    }
                    .foregroundStyle(running ? Theme.red : (mode == .live ? Theme.red : Theme.green))
                }
                .frame(width: 150, height: 150)
                .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .disabled(starting)
            .accessibilityLabel(running ? "Stop bot" : "Start bot")

            HStack {
                botStat("Mode", running ? app.bot.mode.title : "—", color: app.bot.mode == .live && running ? Theme.red : Theme.textPrimary)
                botStat("Uptime", app.bot.startedAt.map { Fmt.duration(now.timeIntervalSince($0)) } ?? "—")
                botStat("Cycles", "\(app.bot.cycles)")
                botStat("Entries", "\(app.bot.entries)", color: Theme.green)
                botStat("Exits", "\(app.bot.exits)", color: Theme.blue)
            }
            if let eval = app.bot.lastEvaluation, running {
                Text("Last cycle: \(eval.eligibleCount) eligible · \(eval.entries.count) entries · \(eval.exits.count) exits\(eval.dailyLossLimitReached ? " · DAILY LIMIT" : "")")
                    .font(.num(10, .medium)).foregroundStyle(Theme.textTertiary)
            }
            if running && app.bot.mode == .live, let exp = app.wallet.sessionExpiresAt {
                Text("Signing session ends \(exp.formatted(date: .omitted, time: .shortened)). The bot stops when it ends.")
                    .font(.system(size: 10, weight: .semibold)).foregroundStyle(Theme.amber)
            }
            Text("While the bot runs, take-profit and stop-loss also manage your manual \(running ? app.bot.mode.title.lowercased() : "paper") positions. Stopping the bot never closes positions.")
                .font(.system(size: 10)).foregroundStyle(Theme.textTertiary).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .card()
    }

    private func botStat(_ title: String, _ value: String, color: Color = Theme.textPrimary) -> some View {
        VStack(spacing: 2) {
            Text(title).microLabel()
            Text(value).font(.num(13, .bold)).foregroundStyle(color).lineLimit(1).minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: Risk

    private func riskCard(_ m: PortfolioMetrics) -> some View {
        let s = app.settings.strategy
        let lossUsed = s.maxDailyLossSOL > 0 ? min(1, max(0, -m.dailyRealizedPNLSOL) / s.maxDailyLossSOL) : 0
        let exposure = m.totalValueSOL > 0 ? m.positionsValueSOL / m.totalValueSOL * 100 : 0
        return VStack(alignment: .leading, spacing: 10) {
            Text("RISK LIMITS · PAPER ACCOUNT").microLabel()
            gauge("Daily loss", "\(Fmt.signedSOL(min(0, m.dailyRealizedPNLSOL))) / -\(Fmt.sol(s.maxDailyLossSOL)) SOL", fraction: lossUsed)
            gauge("Exposure", "\(Fmt.percent(exposure, signed: false)) / \(Fmt.percent(s.maxExposurePercent, decimals: 0, signed: false))",
                  fraction: s.maxExposurePercent > 0 ? min(1, exposure / s.maxExposurePercent) : 0)
            gauge("Open positions", "\(app.portfolio.state.openPositions.count) / \(s.maxOpenPositions)",
                  fraction: s.maxOpenPositions > 0 ? min(1, Double(app.portfolio.state.openPositions.count) / Double(s.maxOpenPositions)) : 0)
        }
        .card()
    }

    private func gauge(_ title: String, _ value: String, fraction: Double) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(title).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.textSecondary)
                Spacer()
                Text(value).font(.num(11, .semibold)).foregroundStyle(Theme.textPrimary)
            }
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(palette.border)
                    Capsule().fill(fraction >= 1 ? Theme.red : (fraction > 0.7 ? Theme.amber : Theme.green))
                        .frame(width: geo.size.width * fraction)
                }
            }
            .frame(height: 4)
        }
    }

    // MARK: Strategy

    private var presets: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("PRESETS").microLabel().padding(.leading, 4)
            HStack(spacing: 6) {
                presetButton("Conservative", .conservative)
                presetButton("Balanced", .default)
                presetButton("Degen", .degen)
            }
        }
    }

    private func presetButton(_ title: String, _ preset: StrategyConfig) -> some View {
        var target = preset
        target.isEnabled = app.settings.strategy.isEnabled
        let selected = app.settings.strategy == target
        return Chip(title: title, selected: selected) { app.settings.strategy = target }
    }

    @ViewBuilder
    private func strategySections(app: Bindable<AppState>) -> some View {
        SettingsSection(title: "Strategy") {
            ToggleRow(title: "Strategy enabled", subtitle: "When off, the bot opens nothing (exits still run)", isOn: app.settings.strategy.isEnabled)
        }
        SettingsSection(title: "Entry conditions") {
            ParameterRow(title: "Min liquidity", value: app.settings.strategy.minLiquidityUSD, step: 1_000, range: 0...5_000_000, unit: "$", decimals: 0)
            Hairline()
            ParameterRow(title: "Max token age", value: app.settings.strategy.maxTokenAgeMinutes, step: 5, range: 0...10_080, unit: "min", decimals: 0)
            Hairline()
            ParameterRow(title: "Min volume 24h", value: app.settings.strategy.minVolumeUSD, step: 1_000, range: 0...50_000_000, unit: "$", decimals: 0)
            Hairline()
            ParameterRow(title: "Min 5m change", value: app.settings.strategy.minPriceChange5mPercent, step: 1, range: -100...1_000, unit: "%", decimals: 0)
            Hairline()
            ParameterRow(title: "Max 5m change", subtitle: "Skip tokens that already ran", value: app.settings.strategy.maxPriceChange5mPercent, step: 10, range: 0...10_000, unit: "%", decimals: 0)
            Hairline()
            ParameterRow(title: "Min buy ratio 5m", value: app.settings.strategy.minBuyRatio, step: 0.05, range: 0...1, decimals: 2)
            Hairline()
            IntParameterRow(title: "Min transactions 5m", value: app.settings.strategy.minTxns5m, range: 0...10_000)
        }
        SettingsSection(title: "Position sizing") {
            ParameterRow(title: "Buy amount", value: app.settings.strategy.buyAmountSOL, step: 0.05, range: 0.01...1_000, unit: "SOL", decimals: 2)
            Hairline()
            ParameterRow(title: "Max position size", value: app.settings.strategy.maxPositionSizeSOL, step: 0.05, range: 0.01...1_000, unit: "SOL", decimals: 2)
            Hairline()
            IntParameterRow(title: "Max open positions", value: app.settings.strategy.maxOpenPositions, range: 1...50)
            Hairline()
            ParameterRow(title: "Max exposure", subtitle: "Share of equity in open positions", value: app.settings.strategy.maxExposurePercent, step: 5, range: 1...100, unit: "%", decimals: 0)
        }
        SettingsSection(title: "Exit conditions") {
            ParameterRow(title: "Take profit", value: app.settings.strategy.takeProfitPercent, step: 5, range: 0...10_000, unit: "%", decimals: 0)
            Hairline()
            ParameterRow(title: "Stop loss", value: app.settings.strategy.stopLossPercent, step: 5, range: 0...100, unit: "%", decimals: 0)
            Hairline()
            ParameterRow(title: "Max hold time", subtitle: "0 = disabled", value: app.settings.strategy.maxHoldMinutes, step: 5, range: 0...10_080, unit: "min", decimals: 0)
        }
        SettingsSection(title: "Risk", footer: "The daily loss limit counts realized PNL since midnight. When reached, the bot stops opening positions until the next day.") {
            ParameterRow(title: "Max daily loss", value: app.settings.strategy.maxDailyLossSOL, step: 0.1, range: 0...1_000, unit: "SOL", decimals: 2)
        }
    }

    // MARK: Log

    private var activityLog: some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "Activity", trailing: app.bot.activity.isEmpty ? nil : "Clear") { app.bot.clearLog() }
            if app.bot.activity.isEmpty {
                EmptyStateView(icon: "text.alignleft", title: "No activity", message: "Start the bot to see entries, exits and blocks here.").card()
            } else {
                VStack(spacing: 0) {
                    ForEach(app.bot.activity.prefix(40)) { item in
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: item.kind.icon).font(.system(size: 12)).foregroundStyle(item.kind.color).frame(width: 16)
                            Text(item.text).font(.system(size: 12)).foregroundStyle(Theme.textPrimary)
                            Spacer(minLength: 4)
                            Text(item.date, format: .dateTime.hour().minute().second()).font(.num(10, .regular)).foregroundStyle(Theme.textTertiary)
                        }
                        .padding(.vertical, 6)
                    }
                }
                .card(padding: 12)
            }
        }
    }
}
