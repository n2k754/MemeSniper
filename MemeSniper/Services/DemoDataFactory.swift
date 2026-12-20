import Foundation

/// Builds a realistic demo history by running scripted orders through `PaperTradingEngine`,
/// so the demo account obeys exactly the same accounting rules as real simulated trading.
enum DemoDataFactory {
    static func makeState(startingBalanceSOL: Double, currentTokens: [Token], execution: ExecutionSettings,
                          now: Date, seed: UInt64 = 42) -> PortfolioState {
        var rng = SeededGenerator(seed: seed)
        let start = now.addingTimeInterval(-3 * 86_400)
        var engine = PaperTradingEngine(state: PortfolioState(startingBalanceSOL: startingBalanceSOL, now: start),
                                        execution: execution)
        let names = ["Velvet Moth", "Rapid Yak", "Lunar Gecko", "Frosty Bison", "Golden Squid", "Pixel Puffin",
                     "Atomic Marmot", "Silent Falcon", "Mega Beetle", "Chrome Koala", "Wild Ferret", "Neon Walrus",
                     "Turbo Mantis", "Glitch Panda"]
        let alphabet = Array("123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz")

        // Closed round trips spread over the last three days.
        var t = start.addingTimeInterval(1_800)
        for name in names {
            let words = name.split(separator: " ")
            let symbol = (String(words[0].prefix(1)) + String(words[1].prefix(3))).uppercased()
            let address = MarketSimulator.addressPrefix + String((0..<41).map { _ in alphabet.randomElement(using: &rng)! })
            let ref = TokenRef(address: address, symbol: symbol, name: name)
            let entry = Double.random(in: 2e-8...4e-7, using: &rng)
            let amount = (Double.random(in: 0.15...0.6, using: &rng) * 100).rounded() / 100
            let win = rng.chance(0.57)
            let multiple = win ? Double.random(in: 1.15...3.2, using: &rng) : Double.random(in: 0.45...0.9, using: &rng)
            let hold = Double.random(in: 240...2_700, using: &rng)
            let reason: TradeReason = win ? (multiple > 1.6 ? .takeProfit : .manual) : (multiple < 0.76 ? .stopLoss : .manual)

            guard let buy = try? engine.buy(token: ref, amountSOL: amount, marketPriceSOL: entry,
                                            reason: .strategyEntry, signalID: "demo:\(address)", at: t) else { continue }
            engine.recordEquity(prices: [address: entry], at: t, force: true)
            // Intermediate marks so the equity curve moves while the position is open.
            for step in 1...3 {
                let f = Double(step) / 4
                let mid = entry * (1 + (multiple - 1) * f) * Double.random(in: 0.93...1.07, using: &rng)
                engine.recordEquity(prices: [address: mid], at: t.addingTimeInterval(hold * f), force: true)
            }
            let exitTime = t.addingTimeInterval(hold)
            _ = try? engine.sell(positionID: buy.positionID, fraction: 1, marketPriceSOL: entry * multiple, reason: reason, at: exitTime)
            engine.recordEquity(prices: [:], at: exitTime, force: true)
            t = exitTime.addingTimeInterval(Double.random(in: 1_800...14_000, using: &rng))
            if t > now.addingTimeInterval(-3_600) { break }
        }

        // A few open positions in tokens currently on the simulated feed.
        let candidates = currentTokens.filter { $0.isSimulated && $0.priceSOL > 0 }.prefix(3)
        var openTime = now.addingTimeInterval(-Double(candidates.count + 1) * 420)
        var prices: [String: Double] = [:]
        for token in candidates {
            let paid = token.priceSOL * Double.random(in: 0.75...1.1, using: &rng)
            let amount = (Double.random(in: 0.2...0.5, using: &rng) * 100).rounded() / 100
            _ = try? engine.buy(token: token.ref, amountSOL: amount, marketPriceSOL: paid, reason: .strategyEntry,
                                signalID: StrategyEngine.entrySignalID(for: token), at: openTime)
            prices[token.address] = paid
            engine.recordEquity(prices: prices, at: openTime, force: true)
            openTime = openTime.addingTimeInterval(420)
        }
        let current = Dictionary(currentTokens.map { ($0.address, $0.priceSOL) }, uniquingKeysWith: { a, _ in a })
        engine.recordEquity(prices: current, at: now, force: true)
        return engine.state
    }
}
