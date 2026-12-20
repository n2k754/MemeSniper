import SwiftUI
import Observation

/// Root object: owns the services, runs the one-second app loop and the sniper cycle.
@MainActor
@Observable
final class AppState {
    let settingsStore: SettingsStore
    let notifications: NotificationService
    let market: MarketDataService
    let portfolio: PortfolioService
    let bot: SniperBotService
    let wallet: WalletService
    let live: LiveTradingService
    var selectedTab: AppTab = .home
    /// Token detail shown as a sheet (from a notification).
    var presentedToken: TokenRoute?
    private(set) var startupWarning: String?

    @ObservationIgnored private var loop: Task<Void, Never>?
    @ObservationIgnored private var lastNewTokenNotice = Date.distantPast

    var settings: AppSettings {
        get { settingsStore.settings }
        set { settingsStore.update(newValue) }
    }

    init() {
        // Build every service from locals first: `self` cannot be read before all properties are set.
        let store = SettingsStore()
        let s = store.settings
        let notifications = NotificationService()
        let market = MarketDataService(source: s.dataSource)
        let (persistence, warning) = PersistenceController.makeDefault()
        let portfolio = PortfolioService(persistence: persistence, execution: s.execution,
                                         startingBalanceSOL: s.simulation.startingBalanceSOL, demoTokens: { market.tokens })
        let wallet = WalletService()
        let live = LiveTradingService(persistence: persistence, wallet: wallet, notifications: notifications,
                                      settings: { store.settings.live })
        settingsStore = store
        self.notifications = notifications
        self.market = market
        self.portfolio = portfolio
        bot = SniperBotService()
        self.wallet = wallet
        self.live = live
        startupWarning = warning

        market.pinnedAddresses = { [weak self] in
            guard let self else { return [] }
            return Set(self.portfolio.state.openPositions.map(\.token.address))
                .union(self.live.ledger.openPositions.map(\.token.address))
        }
        market.onEvents = { [weak self] events in self?.handle(events) }
    }

    // MARK: Loop

    func start() {
        guard loop == nil else { return }
        loop = Task { [weak self] in
            while !Task.isCancelled {
                self?.tick()
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
    }

    func tick(now: Date = Date()) {
        market.tick(now: now)
        portfolio.setExecution(settings.execution)
        wallet.checkSession()
        if bot.isRunning { runBotCycle(now: now) }
        portfolio.tick(prices: market.prices, now: now)
    }

    /// The app went to the background: drop the in-memory signing key.
    func didEnterBackground() {
        if wallet.isSessionUnlocked {
            wallet.lockSession()
            if bot.isRunning && bot.mode == .live {
                stopBot(reason: "Live bot stopped: app moved to background (signing key locked)")
            }
        }
    }

    // MARK: Market events

    private func handle(_ events: [MarketEvent]) {
        let now = Date()
        for event in events {
            switch event {
            case let .newToken(token):
                // One "new token" notice every 15 s at most, and only for tokens passing the scanner filters.
                guard settings.scanner.passes(token, now: now) else { continue }
                if now.timeIntervalSince(lastNewTokenNotice) >= 15 {
                    lastNewTokenNotice = now
                    notifications.post(.newToken, title: "New token · \(token.symbol)",
                                       message: "\(token.name) · mcap \(Fmt.usdCompact(token.marketCapUSD)) · \(token.source.badge)",
                                       tokenAddress: token.address, toast: bot.isRunning)
                }
            case let .rugPull(token):
                if portfolio.state.ledger.openPosition(for: token.address) != nil {
                    notifications.post(.stopLoss, title: "Liquidity pulled · \(token.symbol)",
                                       message: "Simulated rug pull on a token you hold.", tokenAddress: token.address)
                }
            }
        }
    }

    // MARK: Manual trading

    @discardableResult
    func paperBuy(_ token: Token, amountSOL: Double) throws -> Trade {
        let trade = try portfolio.buy(token: token.ref, amountSOL: amountSOL, priceSOL: token.priceSOL, reason: .manual, prices: market.prices)
        Haptics.success()
        notifications.post(.positionOpened, title: "Bought \(token.symbol)",
                           message: "\(Fmt.sol(trade.grossSOL)) SOL @ \(Fmt.price(trade.fillPriceSOL)) · PAPER", tokenAddress: token.address)
        return trade
    }

    @discardableResult
    func paperSell(_ position: Position, fraction: Double) throws -> Trade {
        guard let price = market.prices[position.token.address] ?? lastKnownPrice(position) else { throw TradingError.invalidPrice }
        let trade = try portfolio.sell(positionID: position.id, fraction: fraction, priceSOL: price, reason: .manual, prices: market.prices)
        Haptics.success()
        let pnl = trade.realizedPNLSOL ?? 0
        let closed = portfolio.state.ledger.position(id: position.id)?.isOpen == false
        notifications.post(.positionClosed, title: closed ? "Closed \(position.token.symbol)" : "Sold \(Int(fraction * 100))% \(position.token.symbol)",
                           message: "PNL \(Fmt.signedSOL(pnl)) SOL · PAPER", tokenAddress: position.token.address)
        return trade
    }

    func lastKnownPrice(_ position: Position) -> Double? {
        portfolio.state.trades.last { $0.positionID == position.id }?.fillPriceSOL
            ?? live.ledger.trades.last { $0.positionID == position.id }?.fillPriceSOL
    }

    // MARK: Bot

    /// Reasons the bot cannot start in `mode`, or nil.
    func botStartBlocker(mode: TradingMode) -> String? {
        guard mode == .live else { return settings.strategy.isEnabled ? nil : "Enable the strategy first." }
        let l = settings.live
        if !l.isEnabled || !l.riskAcknowledged { return "Turn on live trading in Settings › Wallet first." }
        if !l.allowBotLiveTrading { return "Allow the bot to trade live in Settings › Wallet first." }
        if !wallet.hasWallet { return "Import a wallet first." }
        if market.source != .dexScreener { return "Live bot trading needs the live DexScreener data source." }
        if !settings.strategy.isEnabled { return "Enable the strategy first." }
        return nil
    }

    func startBot(mode: TradingMode) async {
        if let blocker = botStartBlocker(mode: mode) {
            notifications.post(.error, title: "Bot not started", message: blocker)
            Haptics.error()
            return
        }
        if mode == .live {
            do {
                try await wallet.unlockSession(minutes: settings.live.botSessionMinutes)
            } catch {
                notifications.post(.error, title: "Bot not started", message: error.localizedDescription)
                Haptics.error()
                return
            }
        }
        bot.start(mode: mode)
        Haptics.heavy()
        notifications.post(.botStarted, title: "Sniper bot started",
                           message: mode == .live ? "LIVE mode · real SOL · session \(Int(settings.live.botSessionMinutes)) min" : "Paper mode · virtual SOL")
    }

    func stopBot(reason: String = "Stopped by user") {
        guard bot.isRunning else { return }
        let wasLive = bot.mode == .live
        bot.stop(reason: reason)
        if wasLive { wallet.lockSession() }
        Haptics.heavy()
        notifications.post(.botStopped, title: "Sniper bot stopped", message: reason)
    }

    private func runBotCycle(now: Date) {
        if bot.mode == .live { runLiveCycle(now: now); return }

        let state = portfolio.state
        let prices = market.prices
        let metrics = portfolio.metrics(prices: prices, now: now)
        let strategy = StrategyEngine(config: settings.strategy, execution: settings.execution)
        let evaluation = strategy.evaluate(tokens: market.tokens, ledger: state.ledger, availableSOL: state.cashSOL,
                                           equitySOL: metrics.totalValueSOL, allowEntries: true, now: now)
        bot.recordCycle(evaluation, at: now)

        for action in evaluation.exits {
            guard case let .exit(positionID, price, reason) = action,
                  let position = portfolio.state.ledger.position(id: positionID) else { continue }
            do {
                let trade = try portfolio.sell(positionID: positionID, fraction: 1, priceSOL: price, reason: reason, prices: prices)
                bot.countExit()
                let pnl = trade.realizedPNLSOL ?? 0
                bot.log(.exit, "\(reason.title) \(position.token.symbol): \(Fmt.signedSOL(pnl)) SOL")
                let kind: AppNotification.Kind = reason == .takeProfit ? .takeProfit : (reason == .stopLoss ? .stopLoss : .positionClosed)
                notifications.post(kind, title: "\(reason.title) · \(position.token.symbol)",
                                   message: "Closed at \(Fmt.price(trade.fillPriceSOL)) · PNL \(Fmt.signedSOL(pnl)) SOL · PAPER",
                                   tokenAddress: position.token.address)
                reason == .stopLoss ? Haptics.warning() : Haptics.success()
            } catch {
                bot.log(.error, "Exit \(position.token.symbol) failed: \(error.localizedDescription)")
            }
        }

        notifyDailyLimitIfNeeded(evaluation, now: now)

        for action in evaluation.entries {
            guard case let .enter(token, amount, price, signalID) = action else { continue }
            do {
                let trade = try portfolio.buy(token: token, amountSOL: amount, priceSOL: price, reason: .strategyEntry,
                                              signalID: signalID, prices: prices)
                bot.countEntry()
                bot.log(.entry, "Bought \(token.symbol): \(Fmt.sol(amount)) SOL @ \(Fmt.price(trade.fillPriceSOL))")
                notifications.post(.positionOpened, title: "Sniped \(token.symbol)",
                                   message: "\(Fmt.sol(amount)) SOL @ \(Fmt.price(trade.fillPriceSOL)) · PAPER", tokenAddress: token.address)
                Haptics.tap()
            } catch TradingError.duplicateSignal {
                continue
            } catch {
                portfolio.consume(signalID: signalID)
                bot.log(.error, "Entry \(token.symbol) rejected: \(error.localizedDescription)")
            }
        }
    }

    private func notifyDailyLimitIfNeeded(_ evaluation: StrategyEvaluation, now: Date) {
        guard evaluation.dailyLossLimitReached else { return }
        let today = Calendar.current.startOfDay(for: now)
        guard bot.dailyLimitNotifiedDay != today else { return }
        bot.dailyLimitNotifiedDay = today
        bot.log(.blocked, "Daily loss limit reached: no new entries today")
        notifications.post(.dailyLossLimit, title: "Daily loss limit reached",
                           message: "No new entries until tomorrow. Exits still run.")
        Haptics.warning()
    }

    /// Live cycle: at most one order at a time, evaluated on fresh live data only.
    private func runLiveCycle(now: Date) {
        guard !live.isBusy, now.timeIntervalSince(bot.lastLiveCycle) >= 5 else { return }
        guard market.source == .dexScreener else {
            stopBot(reason: "Live bot stopped: data source is no longer live")
            return
        }
        guard wallet.isSessionUnlocked else {
            stopBot(reason: "Live bot stopped: signing session expired")
            return
        }
        bot.lastLiveCycle = now

        var config = settings.strategy
        config.buyAmountSOL = min(config.buyAmountSOL, settings.live.maxTradeSOL)
        let prices = market.prices
        let walletSOL = wallet.solBalance ?? 0
        let positionsValue = live.ledger.openPositions.reduce(0.0) { $0 + $1.marketValue(at: prices[$1.token.address] ?? $1.entryPriceSOL) }
        let evaluation = StrategyEngine(config: config, execution: settings.execution)
            .evaluate(tokens: market.tokens.filter { $0.source == .dexScreener }, ledger: live.ledger,
                      availableSOL: max(0, walletSOL - LiveTradeGuard.feeReserveSOL),
                      equitySOL: walletSOL + positionsValue, allowEntries: true, now: now)
        bot.recordCycle(evaluation, at: now)
        notifyDailyLimitIfNeeded(evaluation, now: now)

        // One action per cycle: exits first.
        if case let .exit(positionID, price, reason)? = evaluation.exits.first,
           let position = live.ledger.position(id: positionID) {
            Task { [weak self] in
                guard let self else { return }
                do {
                    let preview = try await self.live.prepareSell(position: position, fraction: 1, marketPriceSOL: price, byBot: true)
                    let trade = try await self.live.execute(preview, reason: reason)
                    self.bot.countExit()
                    self.bot.log(.exit, "LIVE \(reason.title) \(position.token.symbol): \(Fmt.signedSOL(trade.realizedPNLSOL ?? 0, decimals: 4)) SOL")
                } catch {
                    self.bot.log(.error, "LIVE exit \(position.token.symbol) failed: \(error.localizedDescription)")
                }
            }
            return
        }
        if case let .enter(ref, amount, _, signalID)? = evaluation.entries.first, let token = market.token(ref.address) {
            live.markProcessed(signalID: signalID)   // never retried, even if it fails
            Task { [weak self] in
                guard let self else { return }
                do {
                    let preview = try await self.live.prepareBuy(token: token, amountSOL: amount, byBot: true)
                    _ = try await self.live.execute(preview, reason: .strategyEntry)
                    self.bot.countEntry()
                    self.bot.log(.entry, "LIVE bought \(token.symbol) for \(Fmt.sol(amount, decimals: 4)) SOL")
                } catch {
                    self.bot.log(.error, "LIVE entry \(token.symbol) failed: \(error.localizedDescription)")
                }
            }
        }
    }
}
