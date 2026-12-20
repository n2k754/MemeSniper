import SwiftUI

struct SettingsView: View {
    @Environment(AppState.self) private var app
    @Environment(\.palette) private var palette
    @State private var confirmReset = false
    @State private var confirmDemo = false

    var body: some View {
        @Bindable var app = app

        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                ScreenHeader(title: "SETTINGS", subtitle: "Changes are saved instantly") {
                    EmptyView()
                }

                NavigationLink {
                    WalletView()
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "wallet.pass.fill").font(.system(size: 20)).foregroundStyle(app.wallet.hasWallet ? Theme.green : Theme.textSecondary)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Wallet & live trading").font(.system(size: 14, weight: .bold)).foregroundStyle(Theme.textPrimary)
                            Text(app.wallet.address.map { "Imported · \(Fmt.shortAddress($0))" } ?? "No wallet imported")
                                .font(.system(size: 11)).foregroundStyle(Theme.textSecondary)
                        }
                        Spacer()
                        if app.settings.live.isEnabled { Tag(text: "LIVE ON", color: Theme.red, icon: "bolt.fill") }
                        Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.textTertiary)
                    }
                    .card()
                }
                .buttonStyle(.plain)

                SettingsSection(title: "Trading (paper)", footer: "Slippage and fee are applied to every simulated fill. Strategy thresholds live in the Sniper tab.") {
                    ParameterRow(title: "Default buy amount", value: $app.settings.strategy.buyAmountSOL, step: 0.05, range: 0.01...1_000, unit: "SOL", decimals: 2)
                    Hairline()
                    ParameterRow(title: "Take profit", value: $app.settings.strategy.takeProfitPercent, step: 5, range: 0...10_000, unit: "%", decimals: 0)
                    Hairline()
                    ParameterRow(title: "Stop loss", value: $app.settings.strategy.stopLossPercent, step: 5, range: 0...100, unit: "%", decimals: 0)
                    Hairline()
                    IntParameterRow(title: "Max open positions", value: $app.settings.strategy.maxOpenPositions, range: 1...50)
                    Hairline()
                    ParameterRow(title: "Max daily loss", value: $app.settings.strategy.maxDailyLossSOL, step: 0.1, range: 0...1_000, unit: "SOL", decimals: 2)
                    Hairline()
                    ParameterRow(title: "Simulated slippage", value: $app.settings.execution.slippagePercent, step: 0.25, range: 0...50, unit: "%", decimals: 2)
                    Hairline()
                    ParameterRow(title: "Simulated fee", subtitle: "Per transaction", value: $app.settings.execution.feeSOL, step: 0.0005, range: 0...0.1, unit: "SOL", decimals: 4)
                }

                SettingsSection(title: "Scanner", footer: "Filters apply to the scanner list and to new-token notifications.") {
                    ParameterRow(title: "Min liquidity", value: $app.settings.scanner.minLiquidityUSD, step: 1_000, range: 0...10_000_000, unit: "$", decimals: 0)
                    Hairline()
                    ParameterRow(title: "Max token age", subtitle: "0 = no limit", value: $app.settings.scanner.maxTokenAgeMinutes, step: 10, range: 0...100_000, unit: "min", decimals: 0)
                    Hairline()
                    ParameterRow(title: "Min volume 24h", value: $app.settings.scanner.minVolumeUSD, step: 1_000, range: 0...100_000_000, unit: "$", decimals: 0)
                    Hairline()
                    HStack {
                        Text("Default sorting").font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.textPrimary)
                        Spacer()
                        Picker("Default sorting", selection: $app.settings.scanner.defaultSort) {
                            ForEach(TokenSort.allCases) { Text($0.title).tag($0) }
                        }
                        .pickerStyle(.menu)
                    }
                    .padding(.vertical, 2)
                }

                SettingsSection(title: "Market data", footer: "The simulator generates fictional tokens. DexScreener provides real public Solana data (read-only, no key). Every screen shows which source is active.") {
                    Picker("Source", selection: Binding(get: { app.settings.dataSource }, set: { newValue in
                        app.settings.dataSource = newValue
                        app.market.setSource(newValue)
                    })) {
                        ForEach(MarketDataSource.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .padding(.vertical, 4)
                }

                SettingsSection(title: "Appearance") {
                    HStack {
                        Text("Theme").font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.textPrimary)
                        Spacer()
                        Picker("Theme", selection: $app.settings.appearance.theme) {
                            ForEach(AppTheme.allCases) { Text($0.title).tag($0) }
                        }
                        .pickerStyle(.menu)
                    }
                    Hairline()
                    ToggleRow(title: "Compact interface", subtitle: "Denser rows and cards", isOn: $app.settings.appearance.compact)
                    Hairline()
                    ToggleRow(title: "Haptic feedback", isOn: $app.settings.appearance.haptics)
                    Hairline()
                    ToggleRow(title: "New-token toasts", subtitle: "Shown while the bot runs; always listed in notifications",
                              isOn: Binding(get: { app.notifications.showNewTokenToasts }, set: { app.notifications.showNewTokenToasts = $0 }))
                }

                SettingsSection(title: "Simulation", footer: "Reset deletes every paper trade and position and restarts with the starting balance. Live wallet records are not affected.") {
                    ParameterRow(title: "Virtual starting balance", subtitle: "Used by the next reset", value: $app.settings.simulation.startingBalanceSOL, step: 1, range: 0.1...100_000, unit: "SOL", decimals: 2)
                    Hairline()
                    Button {
                        Haptics.warning()
                        confirmReset = true
                    } label: {
                        Label("Reset simulation", systemImage: "arrow.counterclockwise").frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .foregroundStyle(Theme.red)
                    .padding(.vertical, 8)
                    Hairline()
                    Button {
                        Haptics.tap()
                        confirmDemo = true
                    } label: {
                        Label("Restore demo data", systemImage: "sparkles.rectangle.stack").frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .foregroundStyle(Theme.textPrimary)
                    .padding(.vertical, 8)
                }

                VStack(alignment: .leading, spacing: 6) {
                    Text("ABOUT").microLabel()
                    Text("MEME SNIPER 1.0 · Paper trading uses virtual SOL only. Live trading (optional) sends real transactions from your own wallet; you are responsible for them. Nothing here is financial advice.")
                        .font(.system(size: 11)).foregroundStyle(Theme.textTertiary)
                }
                .padding(.horizontal, 4)
            }
            .font(.system(size: 13, weight: .medium))
            .padding(.horizontal, 14)
            .padding(.bottom, 20)
        }
        .screenBackground(palette)
        .toolbar(.hidden, for: .navigationBar)
        .alert("Reset simulation?", isPresented: $confirmReset) {
            Button("Reset", role: .destructive) {
                if app.bot.isRunning && app.bot.mode == .paper { app.stopBot(reason: "Stopped for simulation reset") }
                app.portfolio.reset(startingBalanceSOL: app.settings.simulation.startingBalanceSOL)
                app.notifications.post(.info, title: "Simulation reset",
                                       message: "Virtual balance: \(Fmt.sol(app.settings.simulation.startingBalanceSOL, decimals: 2)) SOL")
                Haptics.success()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("All paper trades, positions and performance history will be deleted. This cannot be undone.")
        }
        .alert("Restore demo data?", isPresented: $confirmDemo) {
            Button("Restore", role: .destructive) {
                if app.bot.isRunning && app.bot.mode == .paper { app.stopBot(reason: "Stopped to load demo data") }
                app.portfolio.restoreDemo(startingBalanceSOL: app.settings.simulation.startingBalanceSOL, tokens: app.market.tokens)
                app.notifications.post(.info, title: "Demo data restored", message: "Simulated history replaced your paper account.")
                Haptics.success()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Your current paper account is replaced by a generated demo history.")
        }
    }
}
