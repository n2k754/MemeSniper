import SwiftUI

struct PositionsView: View {
    enum Tab: Hashable { case open, closed }

    @Environment(AppState.self) private var app
    @Environment(\.palette) private var palette
    @State private var tab: Tab = .open
    @State private var mode: TradingMode = .paper
    @State private var sellTarget: Position?
    @State private var livePreview: LiveOrderPreview?
    @State private var preparing = false
    @State private var errorMessage: String?

    private var ledger: PositionLedger { mode == .paper ? app.portfolio.state.ledger : app.live.ledger }

    var body: some View {
        let now = Date()
        let prices = app.market.prices
        let open = ledger.openPositions.sorted { $0.openedAt > $1.openedAt }
        let closed = ledger.closedPositions

        ScrollView {
            VStack(spacing: 12) {
                ScreenHeader(title: "POSITIONS", subtitle: subtitle(open: open, closed: closed)) {
                    ModeTag(mode: mode)
                }
                if !app.live.ledger.positions.isEmpty || app.settings.live.isEnabled {
                    SegmentedTabs(options: [(TradingMode.paper, "PAPER"), (TradingMode.live, "LIVE WALLET")], selection: $mode)
                }
                summary(open: open, closed: closed, prices: prices)
                SegmentedTabs(options: [(Tab.open, "OPEN · \(open.count)"), (Tab.closed, "CLOSED · \(closed.count)")], selection: $tab)

                if tab == .open {
                    if open.isEmpty {
                        EmptyStateView(icon: "briefcase", title: "No open positions",
                                       message: mode == .paper ? "Buy from a token page or start the sniper bot." : "Live positions opened from this app appear here.")
                            .card()
                    }
                    ForEach(open) { p in openRow(p, price: price(p, prices), now: now) }
                } else {
                    if closed.isEmpty { EmptyStateView(icon: "clock.arrow.circlepath", title: "No closed positions").card() }
                    ForEach(closed) { p in closedRow(p) }
                }
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 16)
        }
        .screenBackground(palette)
        .toolbar(.hidden, for: .navigationBar)
        .confirmationDialog(sellTarget.map { "Sell \($0.token.symbol)" } ?? "Sell",
                            isPresented: Binding(get: { sellTarget != nil }, set: { if !$0 { sellTarget = nil } }),
                            titleVisibility: .visible, presenting: sellTarget) { position in
            ForEach([0.25, 0.5, 1.0], id: \.self) { fraction in
                Button(fraction == 1 ? "Sell 100%" : "Sell \(Int(fraction * 100))%", role: fraction == 1 ? ButtonRole.destructive : nil) {
                    sell(position, fraction: fraction)
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { position in
            Text(position.mode == .live ? "Real on-chain sale via Jupiter. You will review the quote first." : "Simulated sale at the current price minus slippage and fee.")
        }
        .sheet(item: $livePreview) { preview in LiveTradeConfirmSheet(preview: preview, reason: .manual) }
        .alert("Sale not executed", isPresented: Binding(get: { errorMessage != nil }, set: { if !$0 { errorMessage = nil } })) {
            Button("OK", role: .cancel) { errorMessage = nil }
        } message: {
            Text(errorMessage ?? "")
        }
    }

    private func price(_ p: Position, _ prices: [String: Double]) -> Double {
        prices[p.token.address] ?? app.lastKnownPrice(p) ?? p.entryPriceSOL
    }

    private func subtitle(open: [Position], closed: [Position]) -> String {
        "\(open.count) open · \(closed.count) closed · \(mode == .paper ? "virtual SOL" : "real SOL")"
    }

    private func summary(open: [Position], closed: [Position], prices: [String: Double]) -> some View {
        let value = open.reduce(0.0) { $0 + $1.marketValue(at: price($1, prices)) }
        let unrealized = open.reduce(0.0) { $0 + $1.unrealizedPNL(at: price($1, prices)) }
        let realized = ledger.positions.reduce(0.0) { $0 + $1.realizedPNLSOL }
        return HStack(spacing: 8) {
            StatCard(title: "Open value", value: "\(Fmt.sol(value)) SOL")
            StatCard(title: "Unrealized", value: Fmt.signedSOL(unrealized), valueColor: Theme.pnlColor(unrealized))
            StatCard(title: "Realized", value: Fmt.signedSOL(realized), valueColor: Theme.pnlColor(realized))
        }
    }

    // MARK: Rows

    private func openRow(_ p: Position, price: Double, now: Date) -> some View {
        let pnl = p.unrealizedPNL(at: price)
        return VStack(spacing: 10) {
            NavigationLink(value: TokenRoute(address: p.token.address)) {
                HStack(spacing: 10) {
                    TokenAvatar(symbol: p.token.symbol, address: p.token.address, size: 34)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 5) {
                            Text(p.token.symbol).font(.system(size: 14, weight: .bold)).foregroundStyle(Theme.textPrimary)
                            if p.openedBy == .strategyEntry { Tag(text: "BOT", color: Theme.green) }
                        }
                        Text("Held \(Fmt.duration(p.duration(now: now)))").font(.num(10, .regular)).foregroundStyle(Theme.textTertiary)
                    }
                    Spacer()
                    VStack(alignment: .trailing, spacing: 2) {
                        SOLAmount(value: pnl, size: 14)
                        PNLBadge(percent: p.unrealizedPNLPercent(at: price), size: 10)
                    }
                }
            }
            .buttonStyle(.plain)
            HStack {
                cell("Entry", Fmt.price(p.entryPriceSOL))
                cell("Current", Fmt.price(price))
                cell("Value", "\(Fmt.sol(p.marketValue(at: price))) SOL")
                cell("Cost", "\(Fmt.sol(p.costBasisSOL)) SOL")
            }
            Button {
                Haptics.tap()
                sellTarget = p
            } label: {
                HStack {
                    if preparing { ProgressView().tint(.white) }
                    Text(p.mode == .live ? "SELL · REAL" : "SELL")
                }
            }
            .buttonStyle(ActionButtonStyle(color: Theme.red, foreground: .white))
            .disabled(preparing || app.live.isBusy)
        }
        .card()
    }

    private func closedRow(_ p: Position) -> some View {
        VStack(spacing: 8) {
            HStack(spacing: 10) {
                TokenAvatar(symbol: p.token.symbol, address: p.token.address, size: 30)
                VStack(alignment: .leading, spacing: 2) {
                    Text(p.token.symbol).font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.textPrimary)
                    Text("\(p.closeReason?.title ?? "Closed") · \(p.closedAt?.formatted(date: .abbreviated, time: .shortened) ?? "")")
                        .font(.system(size: 10)).foregroundStyle(Theme.textTertiary)
                }
                Spacer()
                Tag(text: p.isWin ? "WIN" : "LOSS", color: p.isWin ? Theme.green : Theme.red)
            }
            HStack {
                cell("Entry", Fmt.price(p.entryPriceSOL))
                cell("Exit", p.exitPriceSOL.map { Fmt.price($0) } ?? "—")
                cell("Duration", Fmt.duration(p.duration(now: Date())))
                VStack(alignment: .trailing, spacing: 2) {
                    Text("Realized").microLabel()
                    Text(Fmt.signedSOL(p.realizedPNLSOL)).font(.num(12, .bold)).foregroundStyle(Theme.pnlColor(p.realizedPNLSOL))
                    Text(Fmt.percent(p.realizedPNLPercent)).font(.num(9, .semibold)).foregroundStyle(Theme.pnlColor(p.realizedPNLSOL))
                }
            }
        }
        .card(padding: 12)
    }

    private func cell(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).microLabel()
            Text(value).font(.num(11, .semibold)).foregroundStyle(Theme.textPrimary).lineLimit(1).minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: Actions

    private func sell(_ position: Position, fraction: Double) {
        sellTarget = nil
        if position.mode == .live {
            let marketPrice = app.market.prices[position.token.address] ?? app.lastKnownPrice(position) ?? position.entryPriceSOL
            preparing = true
            Task {
                do {
                    livePreview = try await app.live.prepareSell(position: position, fraction: fraction, marketPriceSOL: marketPrice, byBot: false)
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
