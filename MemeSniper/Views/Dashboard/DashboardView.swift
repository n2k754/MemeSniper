import SwiftUI

struct DashboardView: View {
    @Environment(AppState.self) private var app
    @Environment(\.palette) private var palette
    @State private var showNotifications = false

    var body: some View {
        let now = Date()
        let prices = app.market.prices
        let metrics = app.portfolio.metrics(prices: prices, now: now)
        let state = app.portfolio.state

        ScrollView {
            VStack(spacing: 14) {
                header
                portfolioCard(metrics, state: state)
                statsGrid(metrics, state: state)
                equityCard(state)
                if app.wallet.hasWallet { liveWalletCard }
                activePositions(state, prices: prices, now: now)
                detectedTokens(now: now)
                recentTrades(state)
                Text("Paper trading only uses virtual SOL. Market data source: \(app.market.source.title).")
                    .font(.system(size: 10)).foregroundStyle(Theme.textTertiary).multilineTextAlignment(.center)
                    .padding(.vertical, 6)
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 16)
        }
        .screenBackground(palette)
        .toolbar(.hidden, for: .navigationBar)
        .sheet(isPresented: $showNotifications) { NotificationCenterView() }
    }

    // MARK: Header

    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "scope")
                    .font(.system(size: 18, weight: .black))
                    .foregroundStyle(Theme.green)
                Text("MEME SNIPER")
                    .font(.system(size: 20, weight: .black))
                    .tracking(1.2)
                    .foregroundStyle(Theme.textPrimary)
                Spacer()
                Button {
                    Haptics.tap()
                    showNotifications = true
                } label: {
                    ZStack(alignment: .topTrailing) {
                        Image(systemName: "bell.fill")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Theme.textSecondary)
                            .frame(width: 34, height: 34)
                            .background(palette.card, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).stroke(palette.border, lineWidth: 0.5))
                        if app.notifications.unreadCount > 0 {
                            Text("\(min(app.notifications.unreadCount, 99))")
                                .font(.system(size: 8, weight: .heavy)).foregroundStyle(.black)
                                .padding(.horizontal, 4).padding(.vertical, 1)
                                .background(Theme.green, in: Capsule())
                                .offset(x: 4, y: -4)
                        }
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Notifications")
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    StatusPill(text: "SOLANA", color: Theme.purple)
                    StatusPill(text: "SIMULATION MODE", color: Theme.amber)
                    DataSourceTag(source: app.market.source)
                    StatusPill(text: app.bot.isRunning ? "BOT RUNNING · \(app.bot.mode.title)" : "BOT STOPPED",
                               color: app.bot.isRunning ? Theme.green : Theme.textTertiary, pulsing: app.bot.isRunning)
                    if app.settings.live.isEnabled && app.wallet.hasWallet {
                        StatusPill(text: "LIVE TRADING ARMED", color: Theme.red)
                    }
                }
            }
        }
        .padding(.top, 6)
    }

    // MARK: Portfolio

    private func portfolioCard(_ m: PortfolioMetrics, state: PortfolioState) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("VIRTUAL PORTFOLIO").microLabel()
                Spacer()
                ModeTag(mode: .paper)
            }
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(Fmt.sol(m.totalValueSOL, decimals: 3))
                    .font(.num(32, .heavy))
                    .foregroundStyle(Theme.textPrimary)
                    .contentTransition(.numericText(value: m.totalValueSOL))
                Text("SOL").font(.system(size: 14, weight: .bold)).foregroundStyle(Theme.textSecondary)
                Spacer()
                PNLBadge(percent: m.totalPNLPercent, size: 12)
            }
            Text("≈ \(Fmt.usd(m.totalValueSOL * app.market.solPriceUSD)) at \(Fmt.usd(app.market.solPriceUSD))/SOL (\(app.market.source == .simulated ? "simulated" : "DexScreener"))")
                .font(.num(11, .regular)).foregroundStyle(Theme.textTertiary)
            Hairline()
            HStack {
                pnlColumn("TOTAL PNL", m.totalPNLSOL)
                pnlColumn("TODAY", m.dailyPNLSOL)
                pnlColumn("UNREALIZED", m.unrealizedPNLSOL)
            }
        }
        .card()
        .animation(.easeOut(duration: 0.25), value: m.totalValueSOL)
    }

    private func pnlColumn(_ title: String, _ value: Double) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).microLabel()
            SOLAmount(value: value, size: 14)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func statsGrid(_ m: PortfolioMetrics, state: PortfolioState) -> some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
            StatCard(title: "Virtual balance", value: "\(Fmt.sol(m.cashSOL)) SOL", subtitle: "Start \(Fmt.sol(state.startingBalanceSOL, decimals: 2)) SOL", icon: "wallet.pass")
            StatCard(title: "Win rate", value: m.closedCount == 0 ? "—" : Fmt.percent(m.winRate, signed: false),
                     valueColor: m.winRate >= 50 ? Theme.green : (m.closedCount == 0 ? Theme.textPrimary : Theme.red),
                     subtitle: "\(m.wins)W · \(m.losses)L", icon: "target")
            StatCard(title: "Total trades", value: "\(m.tradeCount)", subtitle: "\(state.openPositions.count) open positions", icon: "arrow.left.arrow.right")
            StatCard(title: "Realized PNL", value: Fmt.signedSOL(m.realizedPNLSOL), valueColor: Theme.pnlColor(m.realizedPNLSOL),
                     subtitle: "Today \(Fmt.signedSOL(m.dailyRealizedPNLSOL))", subtitleColor: Theme.pnlColor(m.dailyRealizedPNLSOL), icon: "checkmark.seal")
        }
    }

    private func equityCard(_ state: PortfolioState) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("PORTFOLIO PERFORMANCE").microLabel()
                Spacer()
                Text("\(state.equityHistory.count) pts").font(.num(10, .medium)).foregroundStyle(Theme.textTertiary)
            }
            EquityChart(points: state.equityHistory, baseline: state.startingBalanceSOL, height: 150)
        }
        .card()
    }

    private var liveWalletCard: some View {
        Button {
            Haptics.tap()
            app.selectedTab = .settings
        } label: {
            HStack(spacing: 10) {
                Image(systemName: "bolt.shield.fill").font(.system(size: 18)).foregroundStyle(app.settings.live.isEnabled ? Theme.red : Theme.textTertiary)
                VStack(alignment: .leading, spacing: 2) {
                    Text("REAL WALLET").microLabel()
                    Text(app.wallet.address.map(Fmt.shortAddress) ?? "—").font(.mono(12, .semibold)).foregroundStyle(Theme.textPrimary)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text(app.wallet.solBalance.map { "\(Fmt.sol($0, decimals: 4)) SOL" } ?? "Tap to refresh")
                        .font(.num(13, .bold)).foregroundStyle(Theme.textPrimary)
                    Text(app.settings.live.isEnabled ? "Live trading ON" : "Live trading OFF")
                        .font(.system(size: 10, weight: .semibold)).foregroundStyle(app.settings.live.isEnabled ? Theme.red : Theme.textTertiary)
                }
            }
            .card()
        }
        .buttonStyle(.plain)
    }

    // MARK: Lists

    private func activePositions(_ state: PortfolioState, prices: [String: Double], now: Date) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "Active positions", trailing: state.openPositions.isEmpty ? nil : "See all") {
                app.selectedTab = .positions
            }
            if state.openPositions.isEmpty {
                EmptyStateView(icon: "briefcase", title: "No open positions", message: "Buy from the scanner or start the sniper bot.").card()
            } else {
                VStack(spacing: 0) {
                    ForEach(state.openPositions.prefix(4)) { p in
                        let price = prices[p.token.address] ?? app.lastKnownPrice(p) ?? p.entryPriceSOL
                        NavigationLink(value: TokenRoute(address: p.token.address)) {
                            HStack(spacing: 10) {
                                TokenAvatar(symbol: p.token.symbol, address: p.token.address, size: 30)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(p.token.symbol).font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.textPrimary)
                                    Text("Held \(Fmt.duration(p.duration(now: now)))").font(.num(10, .regular)).foregroundStyle(Theme.textTertiary)
                                }
                                Spacer()
                                VStack(alignment: .trailing, spacing: 2) {
                                    SOLAmount(value: p.unrealizedPNL(at: price), size: 12)
                                    PNLBadge(percent: p.unrealizedPNLPercent(at: price), size: 10, filled: false)
                                }
                            }
                            .padding(.vertical, 8)
                        }
                        .buttonStyle(.plain)
                        if p.id != state.openPositions.prefix(4).last?.id { Hairline() }
                    }
                }
                .card(padding: 12)
            }
        }
    }

    private func detectedTokens(now: Date) -> some View {
        let tokens = Array(app.market.tokens.sorted { $0.detectedAt > $1.detectedAt }.prefix(5))
        return VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "Recently detected", trailing: "Scanner") { app.selectedTab = .scanner }
            if tokens.isEmpty {
                EmptyStateView(icon: "dot.radiowaves.up.forward", title: app.market.isLoading ? "Loading market data…" : "No tokens yet",
                               message: app.market.lastError).card()
            } else {
                ForEach(tokens) { token in
                    NavigationLink(value: TokenRoute(address: token.address)) {
                        TokenRow(token: token, now: now, held: app.portfolio.state.ledger.openPosition(for: token.address) != nil)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func recentTrades(_ state: PortfolioState) -> some View {
        let trades = Array(state.trades.suffix(8).reversed())
        return VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "Recent transactions", trailing: "\(state.trades.count) total")
            if trades.isEmpty {
                EmptyStateView(icon: "list.bullet.rectangle", title: "No transactions yet").card()
            } else {
                VStack(spacing: 0) {
                    ForEach(trades) { t in
                        TradeRow(trade: t)
                        if t.id != trades.last?.id { Hairline() }
                    }
                }
                .card(padding: 12)
            }
        }
    }
}

/// One fill in a transaction list.
struct TradeRow: View {
    let trade: Trade

    var body: some View {
        HStack(spacing: 10) {
            Text(trade.side == .buy ? "BUY" : "SELL")
                .font(.system(size: 9, weight: .heavy))
                .foregroundStyle(trade.side == .buy ? Theme.green : Theme.red)
                .frame(width: 34, height: 20)
                .background((trade.side == .buy ? Theme.green : Theme.red).opacity(0.12), in: RoundedRectangle(cornerRadius: 5))
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text(trade.token.symbol).font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.textPrimary)
                    if trade.mode == .live { ModeTag(mode: .live) }
                }
                Text("\(trade.reason.title) · \(trade.timestamp.formatted(date: .abbreviated, time: .shortened))")
                    .font(.system(size: 10)).foregroundStyle(Theme.textTertiary)
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 2) {
                Text("\(Fmt.sol(trade.netSOL, decimals: 3)) SOL").font(.num(12, .semibold)).foregroundStyle(Theme.textPrimary)
                if let pnl = trade.realizedPNLSOL {
                    Text(Fmt.signedSOL(pnl)).font(.num(10, .semibold)).foregroundStyle(Theme.pnlColor(pnl))
                } else {
                    Text("@ \(Fmt.price(trade.fillPriceSOL))").font(.num(10, .regular)).foregroundStyle(Theme.textTertiary)
                }
            }
        }
        .padding(.vertical, 8)
    }
}
