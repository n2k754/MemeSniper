import SwiftUI
import UIKit

/// Import a Solana wallet and configure real-money trading.
struct WalletView: View {
    @Environment(AppState.self) private var app
    @Environment(\.palette) private var palette
    @State private var showImport = false
    @State private var confirmRemove = false
    @State private var showRiskSheet = false

    var body: some View {
        @Bindable var app = app

        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                warningBanner
                if app.wallet.hasWallet { walletCard } else { emptyWalletCard }

                SettingsSection(title: "Live trading",
                                footer: "Live orders are routed by Jupiter and signed on this device after Face ID. Only tokens from the live DexScreener feed can be traded.") {
                    ToggleRow(title: "Enable live trading", subtitle: "Real SOL from the imported wallet",
                              isOn: Binding(get: { app.settings.live.isEnabled }, set: { newValue in
                                  if newValue && !app.settings.live.riskAcknowledged { showRiskSheet = true }
                                  else { app.settings.live.isEnabled = newValue }
                                  if !newValue {
                                      app.settings.live.allowBotLiveTrading = false
                                      if app.bot.isRunning && app.bot.mode == .live { app.stopBot(reason: "Live trading turned off") }
                                  }
                              }), tint: Theme.red)
                    Hairline()
                    ToggleRow(title: "Allow the sniper bot to trade live",
                              subtitle: "Bot signs within a time-limited Face ID session",
                              isOn: $app.settings.live.allowBotLiveTrading, tint: Theme.red)
                        .disabled(!app.settings.live.isEnabled)
                    Hairline()
                    ParameterRow(title: "Max per trade", value: $app.settings.live.maxTradeSOL, step: 0.01, range: 0.001...100, unit: "SOL", decimals: 3)
                    Hairline()
                    ParameterRow(title: "Max spend per day", subtitle: "Spent today: \(Fmt.sol(app.live.spentToday(), decimals: 4)) SOL",
                                 value: $app.settings.live.maxDailySpendSOL, step: 0.05, range: 0.001...1_000, unit: "SOL", decimals: 3)
                    Hairline()
                    ParameterRow(title: "Max price impact", value: $app.settings.live.maxPriceImpactPercent, step: 0.5, range: 0.1...50, unit: "%", decimals: 1)
                    Hairline()
                    IntParameterRow(title: "Slippage (bps)", subtitle: "100 bps = 1 %", value: $app.settings.live.slippageBps, range: 10...5_000)
                    Hairline()
                    ParameterRow(title: "Max priority fee", value: Binding(get: { Lamports.toSOL(app.settings.live.maxPriorityFeeLamports) },
                                                                            set: { app.settings.live.maxPriorityFeeLamports = Lamports.from(sol: $0) }),
                                 step: 0.0005, range: 0...0.05, unit: "SOL", decimals: 4)
                    Hairline()
                    ParameterRow(title: "Bot signing session", value: $app.settings.live.botSessionMinutes, step: 5, range: 5...240, unit: "min", decimals: 0)
                }

                SettingsSection(title: "Endpoints", footer: "The public Solana RPC is rate-limited and may drop transactions; a private RPC (Helius, QuickNode, Triton…) is recommended. Only https URLs are accepted.") {
                    endpointField("Solana RPC", text: $app.settings.live.rpcURL)
                    Hairline()
                    endpointField("Jupiter Swap API", text: $app.settings.live.jupiterBaseURL)
                }

                liveTrades
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
        }
        .screenBackground(palette)
        .navigationTitle("Wallet")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbarBackground(palette.backgroundSecondary, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
        .sheet(isPresented: $showImport) { WalletImportView() }
        .sheet(isPresented: $showRiskSheet) { riskSheet }
        .alert("Remove wallet?", isPresented: $confirmRemove) {
            Button("Remove", role: .destructive) {
                if app.bot.isRunning && app.bot.mode == .live { app.stopBot(reason: "Wallet removed") }
                app.wallet.removeWallet()
                app.settings.live.isEnabled = false
                app.settings.live.allowBotLiveTrading = false
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The key is deleted from this device's Keychain. Funds stay in the wallet; make sure you have its recovery phrase.")
        }
        .task {
            if app.wallet.hasWallet, let rpc = try? app.live.rpc() { await app.wallet.refreshBalances(rpc: rpc) }
        }
    }

    // MARK: Sections

    private var warningBanner: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label("Real money", systemImage: "exclamationmark.triangle.fill").font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.red)
            Text("Use a dedicated hot wallet holding only what you can afford to lose. Never import your main wallet. Memecoins are extremely risky: most go to zero and many are scams.")
                .font(.system(size: 11)).foregroundStyle(Theme.textSecondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(Theme.red.opacity(0.08), in: RoundedRectangle(cornerRadius: Theme.corner, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.corner, style: .continuous).stroke(Theme.red.opacity(0.3), lineWidth: 0.5))
    }

    private var emptyWalletCard: some View {
        VStack(spacing: 12) {
            Image(systemName: "key.viewfinder").font(.system(size: 30, weight: .light)).foregroundStyle(Theme.textSecondary)
            Text("No wallet imported").font(.system(size: 14, weight: .bold)).foregroundStyle(Theme.textPrimary)
            Text("Import with a private key (Phantom, Solflare, Backpack export or Solana CLI JSON) or a 12/24-word recovery phrase. The key is stored only in this iPhone's Keychain, behind Face ID.")
                .font(.system(size: 11)).foregroundStyle(Theme.textSecondary).multilineTextAlignment(.center)
            Button("IMPORT WALLET") { Haptics.tap(); showImport = true }
                .buttonStyle(ActionButtonStyle())
        }
        .frame(maxWidth: .infinity)
        .card()
    }

    private var walletCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("IMPORTED WALLET").microLabel()
                Spacer()
                if app.wallet.isRefreshing { ProgressView().controlSize(.small) }
                Button {
                    Haptics.tap()
                    Task { if let rpc = try? app.live.rpc() { await app.wallet.refreshBalances(rpc: rpc) } }
                } label: {
                    Image(systemName: "arrow.clockwise").font(.system(size: 12, weight: .bold))
                }
                .disabled(app.wallet.isRefreshing)
            }
            Button {
                UIPasteboard.general.string = app.wallet.address
                Haptics.success()
                app.notifications.post(.info, title: "Address copied", message: app.wallet.address ?? "", toast: true)
            } label: {
                HStack {
                    Text(app.wallet.address ?? "").font(.mono(11)).foregroundStyle(Theme.textPrimary).lineLimit(1).truncationMode(.middle)
                    Image(systemName: "doc.on.doc").font(.system(size: 11)).foregroundStyle(Theme.textSecondary)
                }
            }
            .buttonStyle(.plain)
            HStack(alignment: .firstTextBaseline) {
                Text(app.wallet.solBalance.map { Fmt.sol($0, decimals: 4) } ?? "—").font(.num(26, .heavy)).foregroundStyle(Theme.textPrimary)
                Text("SOL").font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.textSecondary)
                Spacer()
                if let refreshed = app.wallet.lastRefresh {
                    Text(refreshed, style: .relative).font(.num(10, .regular)).foregroundStyle(Theme.textTertiary)
                }
            }
            if let error = app.wallet.lastError {
                Text(error).font(.system(size: 11)).foregroundStyle(Theme.amber)
            }
            if !app.wallet.tokenBalances.isEmpty {
                Hairline()
                Text("TOKENS").microLabel()
                ForEach(app.wallet.tokenBalances.prefix(12)) { balance in
                    HStack {
                        Text(app.market.token(balance.mint)?.symbol ?? Fmt.shortAddress(balance.mint)).font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.textPrimary)
                        Spacer()
                        Text(Fmt.compact(balance.uiAmount)).font(.num(12, .medium)).foregroundStyle(Theme.textSecondary)
                    }
                }
            }
            Hairline()
            Button(role: .destructive) { confirmRemove = true } label: {
                Label("Remove wallet from this device", systemImage: "trash").font(.system(size: 12, weight: .semibold))
            }
            .foregroundStyle(Theme.red)
        }
        .card()
    }

    private var liveTrades: some View {
        let trades = Array(app.live.ledger.trades.suffix(15).reversed())
        return VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "Live transactions", trailing: "\(app.live.ledger.trades.count) total")
            if trades.isEmpty {
                EmptyStateView(icon: "bolt.horizontal", title: "No live trades yet").card()
            } else {
                VStack(spacing: 0) {
                    ForEach(trades) { t in
                        VStack(alignment: .leading, spacing: 2) {
                            TradeRow(trade: t)
                            if let sig = t.txSignature, let url = URL(string: "https://solscan.io/tx/\(sig)") {
                                Link("Solscan · \(Fmt.shortAddress(sig))", destination: url).font(.system(size: 10, weight: .semibold))
                            }
                        }
                        .padding(.bottom, 6)
                    }
                }
                .card(padding: 12)
            }
        }
    }

    private func endpointField(_ title: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.textSecondary)
            TextField(title, text: text)
                .font(.mono(11))
                .foregroundStyle(Theme.textPrimary)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                .padding(8)
                .background(palette.backgroundSecondary, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
        }
        .padding(.vertical, 4)
    }

    private var riskSheet: some View {
        VStack(alignment: .leading, spacing: 14) {
            Label("Enable live trading", systemImage: "bolt.shield.fill").font(.system(size: 20, weight: .heavy)).foregroundStyle(Theme.red)
            VStack(alignment: .leading, spacing: 8) {
                bullet("Orders spend real SOL from your imported wallet and cannot be reversed.")
                bullet("Memecoins are extremely volatile; rug pulls and honeypots are common. You can lose everything you trade.")
                bullet("Quotes and routes come from Jupiter; prices from DexScreener. Both can be delayed or wrong.")
                bullet("Your limits (per trade, per day, price impact) are enforced before every order, but they do not make trading safe.")
                bullet("This app is not a broker or adviser. You are solely responsible for your trades and for complying with your local laws and taxes.")
            }
            Spacer()
            Button("I UNDERSTAND THE RISKS · ENABLE") {
                app.settings.live.riskAcknowledged = true
                app.settings.live.isEnabled = true
                Haptics.heavy()
                showRiskSheet = false
            }
            .buttonStyle(ActionButtonStyle(color: Theme.red, foreground: .white))
            Button("Cancel") { showRiskSheet = false }
                .frame(maxWidth: .infinity)
                .foregroundStyle(Theme.textSecondary)
        }
        .padding(20)
        .background(palette.background.ignoresSafeArea())
        .presentationDetents([.large])
    }

    private func bullet(_ text: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Circle().fill(Theme.red).frame(width: 5, height: 5).padding(.top, 6)
            Text(text).font(.system(size: 13)).foregroundStyle(Theme.textSecondary)
        }
    }
}
