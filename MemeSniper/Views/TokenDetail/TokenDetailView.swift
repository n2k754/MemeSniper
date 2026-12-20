import SwiftUI
import UIKit

struct TokenDetailView: View {
    let address: String
    @Environment(AppState.self) private var app
    @Environment(\.palette) private var palette
    @State private var range: ChartRange = .m15
    @State private var amount: Double = 0
    @State private var mode: TradingMode = .paper
    @State private var preparing = false
    @State private var livePreview: LiveOrderPreview?
    @State private var errorMessage: String?
    @State private var copied = false

    var body: some View {
        Group {
            if let token = app.market.token(address) {
                content(token)
            } else {
                VStack(spacing: 12) {
                    ProgressView()
                    Text("This token is not in the current \(app.market.source.title) feed.")
                        .font(.system(size: 13)).foregroundStyle(Theme.textSecondary).multilineTextAlignment(.center)
                    Text(address).font(.mono(10)).foregroundStyle(Theme.textTertiary).textSelection(.enabled)
                }
                .padding(30)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(palette.background.ignoresSafeArea())
        .toolbar(.visible, for: .navigationBar)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(palette.backgroundSecondary, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
        .onAppear { if amount == 0 { amount = app.settings.strategy.buyAmountSOL } }
        .sheet(item: $livePreview) { preview in
            LiveTradeConfirmSheet(preview: preview, reason: .manual)
        }
        .alert("Order not executed", isPresented: Binding(get: { errorMessage != nil }, set: { if !$0 { errorMessage = nil } })) {
            Button("OK", role: .cancel) { errorMessage = nil }
        } message: {
            Text(errorMessage ?? "")
        }
    }

    // MARK: Content

    private func content(_ token: Token) -> some View {
        let now = Date()
        let paperPosition = app.portfolio.state.ledger.openPosition(for: token.address)
        let livePosition = app.live.ledger.openPosition(for: token.address)
        let markers = (app.portfolio.state.trades + app.live.ledger.trades)
            .filter { $0.token.address == token.address }
            .map { TradeMarker(id: $0.id, date: $0.timestamp, price: $0.fillPriceSOL, isBuy: $0.side == .buy) }

        return ScrollView {
            VStack(spacing: 12) {
                header(token, now: now)
                PriceChart(points: app.market.history(for: token.address), markers: markers, range: $range)
                    .card()
                if let paperPosition { positionCard(paperPosition, token: token) }
                if let livePosition { positionCard(livePosition, token: token) }
                tradePanel(token)
                statsCard(token)
                riskCard(token, now: now)
                infoCard(token, now: now)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
        }
        .scrollDismissesKeyboard(.interactively)
        .toolbar {
            ToolbarItem(placement: .principal) {
                HStack(spacing: 6) {
                    Text(token.symbol).font(.system(size: 15, weight: .bold)).foregroundStyle(Theme.textPrimary)
                    DataSourceTag(source: token.source)
                }
            }
        }
    }

    private func header(_ token: Token, now: Date) -> some View {
        HStack(spacing: 12) {
            TokenAvatar(symbol: token.symbol, address: token.address, imageURL: token.imageURL, size: 46)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(token.name).font(.system(size: 16, weight: .bold)).foregroundStyle(Theme.textPrimary).lineLimit(1)
                    Text(Fmt.age(token.age(at: now))).font(.num(11, .semibold)).foregroundStyle(Theme.green)
                }
                Button {
                    UIPasteboard.general.string = token.address
                    Haptics.success()
                    copied = true
                    Task { try? await Task.sleep(nanoseconds: 1_500_000_000); copied = false }
                } label: {
                    HStack(spacing: 4) {
                        Text(Fmt.shortAddress(token.address)).font(.mono(11))
                        Image(systemName: copied ? "checkmark" : "doc.on.doc").font(.system(size: 10))
                    }
                    .foregroundStyle(copied ? Theme.green : Theme.textSecondary)
                }
                .buttonStyle(.plain)
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 3) {
                Text(Fmt.usdCompact(token.marketCapUSD)).font(.num(16, .bold)).foregroundStyle(Theme.textPrimary)
                Text("MCAP").microLabel()
            }
        }
        .card()
    }

    // MARK: Position

    private func positionCard(_ position: Position, token: Token) -> some View {
        let price = token.priceSOL
        let pnl = position.unrealizedPNL(at: price)
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("YOUR POSITION").microLabel()
                ModeTag(mode: position.mode)
                Spacer()
                PNLBadge(percent: position.unrealizedPNLPercent(at: price), size: 11)
            }
            HStack {
                column("Tokens", Fmt.compact(position.quantity))
                column("Entry", Fmt.price(position.entryPriceSOL))
                column("Value", "\(Fmt.sol(position.marketValue(at: price))) SOL")
                VStack(alignment: .trailing, spacing: 2) {
                    Text("uPNL").microLabel()
                    SOLAmount(value: pnl, size: 13)
                }
            }
            HStack(spacing: 6) {
                ForEach([0.25, 0.5, 1.0], id: \.self) { fraction in
                    Button(fraction == 1 ? "SELL ALL" : "SELL \(Int(fraction * 100))%") {
                        sell(position, fraction: fraction, token: token)
                    }
                    .buttonStyle(ActionButtonStyle(color: Theme.red.opacity(fraction == 1 ? 1 : 0.18),
                                                   foreground: fraction == 1 ? .white : Theme.red))
                    .disabled(preparing || app.live.isBusy)
                }
            }
        }
        .card()
    }

    private func column(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).microLabel()
            Text(value).font(.num(12, .semibold)).foregroundStyle(Theme.textPrimary).lineLimit(1).minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: Trade panel

    private func tradePanel(_ token: Token) -> some View {
        let liveAvailable = token.source == .dexScreener
        let isLive = mode == .live && liveAvailable
        let quote = app.portfolio.quoteBuy(amountSOL: amount, priceSOL: token.priceSOL)
        let maxAmount = isLive
            ? max(0, min(app.settings.live.maxTradeSOL, (app.wallet.solBalance ?? 0) - LiveTradeGuard.feeReserveSOL))
            : app.portfolio.maxBuyAmountSOL

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("BUY").microLabel()
                Spacer()
                Text(isLive ? "Wallet \(app.wallet.solBalance.map { Fmt.sol($0, decimals: 4) } ?? "—") SOL"
                            : "Balance \(Fmt.sol(app.portfolio.state.cashSOL)) SOL")
                    .font(.num(11, .medium)).foregroundStyle(Theme.textSecondary)
            }
            if liveAvailable {
                SegmentedTabs(options: [(TradingMode.paper, "PAPER · VIRTUAL"), (TradingMode.live, "LIVE · REAL SOL")], selection: $mode)
            }

            HStack(spacing: 8) {
                TextField("0.0", value: $amount, format: .number.precision(.fractionLength(0...4)))
                    .keyboardType(.decimalPad)
                    .font(.num(20, .bold))
                    .foregroundStyle(Theme.textPrimary)
                Text("SOL").font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.textSecondary)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(palette.backgroundSecondary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(isLive ? Theme.red.opacity(0.5) : palette.border, lineWidth: 0.6))

            HStack(spacing: 6) {
                ForEach([0.05, 0.1, 0.25, 0.5, 1.0], id: \.self) { preset in
                    Chip(title: Fmt.sol(preset, decimals: preset < 0.1 ? 2 : (preset < 1 ? 2 : 0)), selected: abs(amount - preset) < 1e-9) { amount = preset }
                }
                Chip(title: "MAX", selected: false) { amount = (maxAmount * 10_000).rounded(.down) / 10_000 }
            }

            if isLive {
                VStack(alignment: .leading, spacing: 4) {
                    Label("Real swap via Jupiter from your wallet. Face ID required.", systemImage: "exclamationmark.triangle.fill")
                        .font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.red)
                    Text("Caps: \(Fmt.sol(app.settings.live.maxTradeSOL)) SOL per trade · \(Fmt.sol(max(0, app.settings.live.maxDailySpendSOL - app.live.spentToday()))) SOL left today · slippage \(Fmt.percent(Double(app.settings.live.slippageBps) / 100, signed: false))")
                        .font(.system(size: 10)).foregroundStyle(Theme.textSecondary)
                }
            } else if let quote {
                VStack(spacing: 0) {
                    StatRow(label: "Est. tokens", value: Fmt.compact(quote.quantity))
                    StatRow(label: "Fill price (+\(Fmt.percent(app.settings.execution.slippagePercent, signed: false)) slippage)", value: Fmt.price(quote.fillPriceSOL))
                    StatRow(label: "Simulated fee", value: "\(Fmt.sol(quote.feeSOL, decimals: 4)) SOL")
                    StatRow(label: "Total debited", value: "\(Fmt.sol(quote.netSOL, decimals: 4)) SOL")
                }
            }

            Button {
                buy(token, live: isLive)
            } label: {
                HStack {
                    if preparing { ProgressView().tint(.black) }
                    Text(isLive ? "BUY \(token.symbol) WITH REAL SOL" : "BUY \(token.symbol) · PAPER")
                }
            }
            .buttonStyle(ActionButtonStyle(color: isLive ? Theme.red : Theme.green, foreground: isLive ? .white : .black))
            .disabled(preparing || amount <= 0 || app.live.isBusy)

            if !liveAvailable {
                Text("Live trading is only possible for tokens from the live DexScreener feed. Simulated tokens do not exist on-chain.")
                    .font(.system(size: 10)).foregroundStyle(Theme.textTertiary)
            }
        }
        .card()
    }

    // MARK: Stats, risk, info

    private func statsCard(_ token: Token) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("STATISTICS").microLabel()
            Grid(horizontalSpacing: 14, verticalSpacing: 0) {
                GridRow {
                    StatRow(label: "Price", value: "\(Fmt.price(token.priceSOL)) SOL")
                    StatRow(label: "Price USD", value: "$\(Fmt.price(token.priceUSD))")
                }
                GridRow {
                    StatRow(label: "Liquidity", value: Fmt.usdCompact(token.liquidityUSD))
                    StatRow(label: "Mcap", value: Fmt.usdCompact(token.marketCapUSD))
                }
                GridRow {
                    StatRow(label: "Vol 24h", value: Fmt.usdCompact(token.volume24hUSD))
                    StatRow(label: "Vol 5m", value: Fmt.usdCompact(token.volume5mUSD))
                }
                GridRow {
                    StatRow(label: "5m", value: Fmt.percent(token.priceChange5m), valueColor: Theme.pnlColor(token.priceChange5m))
                    StatRow(label: "1h", value: Fmt.percent(token.priceChange1h), valueColor: Theme.pnlColor(token.priceChange1h))
                }
                GridRow {
                    StatRow(label: "24h", value: Fmt.percent(token.priceChange24h), valueColor: Theme.pnlColor(token.priceChange24h))
                    StatRow(label: "Txns 24h", value: "\(token.txns24h.total)")
                }
                GridRow {
                    StatRow(label: "Buys 5m", value: "\(token.txns5m.buys)", valueColor: Theme.green)
                    StatRow(label: "Sells 5m", value: "\(token.txns5m.sells)", valueColor: Theme.red)
                }
            }
        }
        .card()
    }

    private func riskCard(_ token: Token, now: Date) -> some View {
        let overall = RiskAnalyzer.overall(for: token, now: now)
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("RISK INDICATORS").microLabel()
                Spacer()
                Tag(text: "RISK \(overall.title)", color: color(for: overall))
            }
            ForEach(RiskAnalyzer.indicators(for: token, now: now)) { indicator in
                HStack(spacing: 8) {
                    Circle().fill(color(for: indicator.level)).frame(width: 7, height: 7)
                    Text(indicator.title).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.textPrimary)
                    Spacer()
                    Text(indicator.detail).font(.system(size: 11)).foregroundStyle(Theme.textSecondary).lineLimit(1).minimumScaleFactor(0.8)
                }
            }
            Text("Heuristic only. Not financial advice.").font(.system(size: 10)).foregroundStyle(Theme.textTertiary)
        }
        .card()
    }

    private func color(for level: RiskLevel) -> Color {
        switch level {
        case .low: return Theme.green
        case .medium: return Theme.amber
        case .high: return Theme.red
        case .unknown: return Theme.textTertiary
        }
    }

    private func infoCard(_ token: Token, now: Date) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("TOKEN INFO").microLabel()
            StatRow(label: "Mint", value: Fmt.shortAddress(token.address), mono: true)
            if let pair = token.pairAddress { StatRow(label: "Pair", value: Fmt.shortAddress(pair), mono: true) }
            if let dex = token.dexID { StatRow(label: "DEX", value: dex) }
            StatRow(label: "Created", value: token.createdAt.formatted(date: .abbreviated, time: .shortened))
            StatRow(label: "Detected", value: token.detectedAt.formatted(date: .omitted, time: .standard))
            StatRow(label: "Data", value: token.source.badge, valueColor: token.source.isLive ? Theme.blue : Theme.amber)
            if token.source.isLive, let url = URL(string: "https://dexscreener.com/solana/\(token.pairAddress ?? token.address)") {
                Link(destination: url) {
                    Label("Open on DexScreener", systemImage: "arrow.up.right.square").font(.system(size: 12, weight: .semibold))
                }
                .padding(.top, 4)
            }
        }
        .card()
    }

    // MARK: Actions

    private func buy(_ token: Token, live: Bool) {
        if live {
            preparing = true
            Task {
                do {
                    livePreview = try await app.live.prepareBuy(token: token, amountSOL: amount, byBot: false)
                } catch {
                    errorMessage = error.localizedDescription
                    Haptics.error()
                }
                preparing = false
            }
        } else {
            do {
                try app.paperBuy(token, amountSOL: amount)
            } catch {
                errorMessage = error.localizedDescription
                Haptics.error()
            }
        }
    }

    private func sell(_ position: Position, fraction: Double, token: Token) {
        if position.mode == .live {
            preparing = true
            Task {
                do {
                    livePreview = try await app.live.prepareSell(position: position, fraction: fraction, marketPriceSOL: token.priceSOL, byBot: false)
                } catch {
                    errorMessage = error.localizedDescription
                    Haptics.error()
                }
                preparing = false
            }
        } else {
            do {
                try app.paperSell(position, fraction: fraction)
            } catch {
                errorMessage = error.localizedDescription
                Haptics.error()
            }
        }
    }
}
