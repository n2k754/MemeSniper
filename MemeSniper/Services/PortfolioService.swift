import Foundation
import Observation

/// Owns the paper account: runs orders through `PaperTradingEngine` and persists every change.
@MainActor
@Observable
final class PortfolioService {
    private(set) var engine: PaperTradingEngine
    private(set) var lastSaveError: String?
    @ObservationIgnored private let persistence: PersistenceController

    var state: PortfolioState { engine.state }

    init(persistence: PersistenceController, execution: ExecutionSettings, startingBalanceSOL: Double, demoTokens: () -> [Token]) {
        self.persistence = persistence
        let now = Date()
        if let saved = try? persistence.loadPaperState() {
            engine = PaperTradingEngine(state: saved, execution: execution)
        } else {
            // First launch: realistic demo history, clearly simulated.
            let demo = DemoDataFactory.makeState(startingBalanceSOL: startingBalanceSOL, currentTokens: demoTokens(),
                                                 execution: execution, now: now)
            engine = PaperTradingEngine(state: demo, execution: execution)
            save()
        }
    }

    func setExecution(_ execution: ExecutionSettings) {
        if engine.execution != execution { engine.execution = execution }
    }

    func metrics(prices: [String: Double], now: Date = Date()) -> PortfolioMetrics {
        PortfolioMetrics.compute(state: engine.state, prices: prices, now: now)
    }

    func quoteBuy(amountSOL: Double, priceSOL: Double) -> OrderQuote? {
        try? engine.quoteBuy(amountSOL: amountSOL, marketPriceSOL: priceSOL)
    }

    func quoteSell(positionID: UUID, fraction: Double, priceSOL: Double) -> OrderQuote? {
        guard let p = engine.state.ledger.position(id: positionID), p.isOpen else { return nil }
        return try? engine.quoteSell(quantity: fraction >= 1 ? p.quantity : p.quantity * fraction, marketPriceSOL: priceSOL)
    }

    var maxBuyAmountSOL: Double { engine.maxBuyAmountSOL }

    @discardableResult
    func buy(token: TokenRef, amountSOL: Double, priceSOL: Double, reason: TradeReason, signalID: String? = nil,
             prices: [String: Double]) throws -> Trade {
        let trade = try engine.buy(token: token, amountSOL: amountSOL, marketPriceSOL: priceSOL, reason: reason,
                                   signalID: signalID, at: Date())
        engine.recordEquity(prices: prices, at: trade.timestamp, force: true)
        save()
        return trade
    }

    @discardableResult
    func sell(positionID: UUID, fraction: Double, priceSOL: Double, reason: TradeReason, prices: [String: Double]) throws -> Trade {
        let trade = try engine.sell(positionID: positionID, fraction: fraction, marketPriceSOL: priceSOL, reason: reason, at: Date())
        engine.recordEquity(prices: prices, at: trade.timestamp, force: true)
        save()
        return trade
    }

    func consume(signalID: String) { engine.consume(signalID: signalID) }

    /// Periodic equity snapshot (throttled by the engine) and save.
    func tick(prices: [String: Double], now: Date) {
        let before = engine.state.equityHistory.count
        engine.recordEquity(prices: prices, at: now)
        if engine.state.equityHistory.count != before { save() }
    }

    func reset(startingBalanceSOL: Double) {
        try? persistence.deleteAll(mode: .paper)
        engine.reset(startingBalanceSOL: startingBalanceSOL, at: Date())
        save()
    }

    func restoreDemo(startingBalanceSOL: Double, tokens: [Token]) {
        try? persistence.deleteAll(mode: .paper)
        engine.replaceState(DemoDataFactory.makeState(startingBalanceSOL: startingBalanceSOL, currentTokens: tokens,
                                                      execution: engine.execution, now: Date(),
                                                      seed: UInt64.random(in: 1...UInt64.max)))
        save()
    }

    func save() {
        do {
            try persistence.savePaper(engine.state)
            lastSaveError = nil
        } catch {
            lastSaveError = error.localizedDescription
        }
    }
}
