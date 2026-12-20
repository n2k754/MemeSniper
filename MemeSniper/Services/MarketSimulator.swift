import Foundation

/// Deterministic random number generator (SplitMix64), so simulations and tests are reproducible.
struct SeededGenerator: RandomNumberGenerator {
    private var state: UInt64

    init(seed: UInt64) { state = seed }

    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }

    mutating func gaussian() -> Double {
        let u1 = max(Double.random(in: 0..<1, using: &self), 1e-12)
        let u2 = Double.random(in: 0..<1, using: &self)
        return sqrt(-2 * log(u1)) * cos(2 * .pi * u2)
    }

    mutating func chance(_ p: Double) -> Bool { Double.random(in: 0..<1, using: &self) < p }
}

enum MarketEvent: Equatable {
    case newToken(Token)
    case rugPull(Token)
}

/// Generates a synthetic memecoin market: launches, pumps, distributions and rug pulls.
/// Every token it creates is marked `.simulated` and has an address starting with "SIM"
/// (not valid base58), so it can never be confused with or traded as a real mint.
final class MarketSimulator {
    enum Regime: String, CaseIterable {
        case launch, accumulation, pump, distribution, bleed, dead

        /// (drift per second, volatility per second)
        var dynamics: (drift: Double, vol: Double) {
            switch self {
            case .launch: return (0.0030, 0.030)
            case .pump: return (0.0040, 0.025)
            case .accumulation: return (0.0002, 0.012)
            case .distribution: return (-0.0025, 0.020)
            case .bleed: return (-0.0008, 0.010)
            case .dead: return (-0.0003, 0.004)
            }
        }

        var activity: Double {
            switch self {
            case .launch: return 6
            case .pump: return 5
            case .accumulation: return 2.5
            case .distribution: return 4
            case .bleed: return 1.5
            case .dead: return 0.3
            }
        }
    }

    struct Tick {
        let timestamp: Date
        let priceSOL: Double
        let volumeUSD: Double
        let buys: Int
        let sells: Int
    }

    struct SimToken {
        var token: Token
        var regime: Regime
        var regimeSecondsLeft: Int
        let launchPriceSOL: Double
        let launchLiquidityUSD: Double
        var ticks: [Tick]
        var lastTick: Date
        var totalVolumeUSD: Double
        var totalBuys: Int
        var totalSells: Int
        var rugged: Bool
    }

    static let supply: Double = 1_000_000_000
    static let maxTicks = 3_600
    static let addressPrefix = "SIM"

    private(set) var solPriceUSD: Double
    private var rng: SeededGenerator
    private var sims: [String: SimToken] = [:]
    private var order: [String] = []
    private var lastTick: Date
    private var nameIndex = 0

    /// Probability per second that a new token launches.
    var launchProbability: Double = 0.05
    var maxTokens = 60

    init(seed: UInt64, now: Date, initialTokenCount: Int = 16) {
        rng = SeededGenerator(seed: seed)
        solPriceUSD = 180
        lastTick = now
        for _ in 0..<initialTokenCount {
            let age = Double.random(in: 20...6_000, using: &rng)
            spawn(createdAt: now.addingTimeInterval(-age), now: now, detectedAt: now)
        }
    }

    var tokens: [Token] { order.compactMap { sims[$0]?.token } }

    func token(_ address: String) -> Token? { sims[address]?.token }

    func history(for address: String) -> [PricePoint] {
        sims[address]?.ticks.map { PricePoint(timestamp: $0.timestamp, priceSOL: $0.priceSOL, volumeUSD: $0.volumeUSD) } ?? []
    }

    /// Advances the market to `now` in one-second steps (at most 300 steps per call).
    @discardableResult
    func tick(now: Date) -> [MarketEvent] {
        let elapsed = Int(now.timeIntervalSince(lastTick))
        guard elapsed >= 1 else { return [] }
        let steps = min(elapsed, 300)
        var events: [MarketEvent] = []

        for step in 1...steps {
            let t = now.addingTimeInterval(Double(step - steps))
            solPriceUSD *= exp(rng.gaussian() * 0.0004)
            solPriceUSD = min(max(solPriceUSD, 60), 600)
            for address in order {
                guard var sim = sims[address] else { continue }
                if let event = advance(&sim, to: t) { events.append(event) }
                sims[address] = sim
            }
            if rng.chance(launchProbability) {
                let token = spawn(createdAt: t, now: t, detectedAt: t)
                events.append(.newToken(token))
            }
        }
        for address in order { refreshMetrics(address, now: now) }
        lastTick = now
        return events
    }

    /// Removes the oldest tokens beyond `maxTokens`, never those in `keeping` (e.g. held positions).
    func prune(keeping: Set<String>) {
        guard order.count > maxTokens else { return }
        let removable = order
            .filter { !keeping.contains($0) }
            .sorted { (sims[$0]?.token.createdAt ?? .distantPast) < (sims[$1]?.token.createdAt ?? .distantPast) }
        for address in removable.prefix(order.count - maxTokens) {
            sims[address] = nil
            order.removeAll { $0 == address }
        }
    }

    // MARK: - Internals

    @discardableResult
    private func spawn(createdAt: Date, now: Date, detectedAt: Date) -> Token {
        let (name, symbol) = nextName()
        let mcapUSD = Double.random(in: 4_000...60_000, using: &rng)
        let priceSOL = mcapUSD / Self.supply / solPriceUSD
        let liquidity = mcapUSD * Double.random(in: 0.25...0.6, using: &rng)
        let token = Token(
            address: randomAddress(), name: name, symbol: symbol, imageURL: nil, pairAddress: nil, dexID: "sim-amm",
            createdAt: createdAt, detectedAt: detectedAt, priceSOL: priceSOL, priceUSD: priceSOL * solPriceUSD,
            marketCapUSD: mcapUSD, liquidityUSD: liquidity, volume24hUSD: 0, volume5mUSD: 0,
            priceChange5m: 0, priceChange1h: 0, priceChange24h: 0, txns5m: .zero, txns24h: .zero,
            source: .simulated, decimals: 6,
            topHoldersPercent: Double.random(in: 12...55, using: &rng),
            mintAuthorityRevoked: rng.chance(0.85), freezeAuthorityRevoked: rng.chance(0.9), lpBurned: rng.chance(0.7))
        var sim = SimToken(token: token, regime: .launch, regimeSecondsLeft: Int.random(in: 30...120, using: &rng),
                           launchPriceSOL: priceSOL, launchLiquidityUSD: liquidity,
                           ticks: [Tick(timestamp: createdAt, priceSOL: priceSOL, volumeUSD: 0, buys: 0, sells: 0)],
                           lastTick: createdAt, totalVolumeUSD: 0, totalBuys: 0, totalSells: 0, rugged: false)
        // Bring tokens created in the past up to `now`.
        var t = createdAt.addingTimeInterval(1)
        while t <= now {
            _ = advance(&sim, to: t)
            t = t.addingTimeInterval(1)
        }
        sims[token.address] = sim
        order.append(token.address)
        refreshMetrics(token.address, now: now)
        return sims[token.address]!.token
    }

    /// One-second step. Returns a rug event when the pool is pulled.
    private func advance(_ sim: inout SimToken, to t: Date) -> MarketEvent? {
        guard t > sim.lastTick else { return nil }
        sim.lastTick = t
        var event: MarketEvent?

        sim.regimeSecondsLeft -= 1
        if sim.regimeSecondsLeft <= 0 {
            if !sim.rugged, nextIsRug(after: sim.regime) {
                sim.rugged = true
                sim.token.priceSOL *= Double.random(in: 0.04...0.25, using: &rng)
                sim.regime = .dead
                sim.regimeSecondsLeft = Int.random(in: 600...3_600, using: &rng)
                event = .rugPull(sim.token)
            } else {
                sim.regime = nextRegime(after: sim.regime, rugged: sim.rugged)
                sim.regimeSecondsLeft = duration(of: sim.regime)
            }
        }

        let (drift, vol) = sim.regime.dynamics
        let ret = drift + vol * rng.gaussian()
        let price = max(sim.token.priceSOL * exp(ret), 1e-15)
        sim.token.priceSOL = price

        // Constant-product pool: pool value grows with sqrt(price).
        let liquidityFactor = sim.rugged ? 0.03 : 1.0
        sim.token.liquidityUSD = max(50, sim.launchLiquidityUSD * sqrt(price / sim.launchPriceSOL) * liquidityFactor)

        let lambda = sim.regime.activity * (0.5 + min(sim.token.liquidityUSD / 50_000, 2))
        let count = Int(Double.random(in: 0...(lambda * 2), using: &rng))
        let buyShare = min(max(0.5 + ret * 15, 0.12), 0.88)
        var buys = 0
        for _ in 0..<count where rng.chance(buyShare) { buys += 1 }
        let sells = count - buys
        let avgTradeUSD = max(5, sim.token.liquidityUSD * 0.004 * Double.random(in: 0.3...1.7, using: &rng))
        let volume = Double(count) * avgTradeUSD

        sim.totalVolumeUSD += volume
        sim.totalBuys += buys
        sim.totalSells += sells
        sim.ticks.append(Tick(timestamp: t, priceSOL: price, volumeUSD: volume, buys: buys, sells: sells))
        if sim.ticks.count > Self.maxTicks { sim.ticks.removeFirst(sim.ticks.count - Self.maxTicks) }
        return event
    }

    private func refreshMetrics(_ address: String, now: Date) {
        guard var sim = sims[address], let last = sim.ticks.last else { return }
        let price = last.priceSOL
        let ticks = sim.ticks
        // Ticks are in time order: binary search for the first tick at or after `cutoff`.
        func firstIndex(atOrAfter cutoff: Date) -> Int {
            var lo = 0, hi = ticks.count
            while lo < hi {
                let mid = (lo + hi) / 2
                if ticks[mid].timestamp < cutoff { lo = mid + 1 } else { hi = mid }
            }
            return min(lo, ticks.count - 1)
        }
        func change(over seconds: TimeInterval) -> Double {
            let ref = ticks[firstIndex(atOrAfter: now.addingTimeInterval(-seconds))].priceSOL
            return ref > 0 ? (price / ref - 1) * 100 : 0
        }
        let recent = ticks[firstIndex(atOrAfter: now.addingTimeInterval(-300))...]
        sim.token.priceUSD = price * solPriceUSD
        sim.token.marketCapUSD = sim.token.priceUSD * Self.supply
        sim.token.priceChange5m = change(over: 300)
        sim.token.priceChange1h = change(over: 3_600)
        sim.token.priceChange24h = sim.launchPriceSOL > 0 ? (price / sim.launchPriceSOL - 1) * 100 : 0
        sim.token.volume5mUSD = recent.reduce(0) { $0 + $1.volumeUSD }
        sim.token.volume24hUSD = sim.totalVolumeUSD
        sim.token.txns5m = TxnCounts(buys: recent.reduce(0) { $0 + $1.buys }, sells: recent.reduce(0) { $0 + $1.sells })
        sim.token.txns24h = TxnCounts(buys: sim.totalBuys, sells: sim.totalSells)
        sims[address] = sim
    }

    private func nextIsRug(after regime: Regime) -> Bool {
        switch regime {
        case .launch: return rng.chance(0.08)
        case .pump: return rng.chance(0.05)
        case .distribution: return rng.chance(0.10)
        case .bleed: return rng.chance(0.08)
        case .accumulation: return rng.chance(0.04)
        case .dead: return false
        }
    }

    private func nextRegime(after regime: Regime, rugged: Bool) -> Regime {
        if rugged { return rng.chance(0.02) ? .bleed : .dead }
        let table: [(Regime, Double)]
        switch regime {
        case .launch: table = [(.pump, 0.5), (.accumulation, 0.3), (.distribution, 0.2)]
        case .accumulation: table = [(.pump, 0.35), (.accumulation, 0.25), (.distribution, 0.25), (.bleed, 0.15)]
        case .pump: table = [(.distribution, 0.45), (.accumulation, 0.35), (.pump, 0.2)]
        case .distribution: table = [(.bleed, 0.35), (.accumulation, 0.4), (.pump, 0.25)]
        case .bleed: table = [(.accumulation, 0.4), (.dead, 0.35), (.pump, 0.25)]
        case .dead: table = [(.dead, 0.9), (.accumulation, 0.1)]
        }
        var roll = Double.random(in: 0..<1, using: &rng)
        for (next, p) in table {
            if roll < p { return next }
            roll -= p
        }
        return table.last!.0
    }

    private func duration(of regime: Regime) -> Int {
        switch regime {
        case .launch: return Int.random(in: 30...120, using: &rng)
        case .pump: return Int.random(in: 20...180, using: &rng)
        case .accumulation: return Int.random(in: 30...300, using: &rng)
        case .distribution: return Int.random(in: 20...150, using: &rng)
        case .bleed: return Int.random(in: 60...400, using: &rng)
        case .dead: return Int.random(in: 300...1_800, using: &rng)
        }
    }

    private static let base58Alphabet = Array("123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz")

    private func randomAddress() -> String {
        Self.addressPrefix + String((0..<41).map { _ in Self.base58Alphabet.randomElement(using: &rng)! })
    }

    private static let adjectives = ["Quantum", "Neon", "Cosmic", "Laser", "Turbo", "Hyper", "Pixel", "Velvet", "Atomic",
                                     "Lunar", "Solar", "Glitch", "Crystal", "Thunder", "Shadow", "Golden", "Rapid", "Frosty",
                                     "Chrome", "Electric", "Silent", "Wild", "Tiny", "Mega", "Stealth"]
    private static let nouns = ["Hamster", "Otter", "Toad", "Llama", "Walrus", "Gecko", "Penguin", "Ferret", "Koala",
                                "Badger", "Lobster", "Mantis", "Narwhal", "Raccoon", "Panda", "Falcon", "Bison", "Moth",
                                "Yak", "Sloth", "Squid", "Puffin", "Weasel", "Beetle", "Marmot"]

    private func nextName() -> (String, String) {
        nameIndex += 1
        let adj = Self.adjectives.randomElement(using: &rng)!
        let noun = Self.nouns.randomElement(using: &rng)!
        let symbol = (String(adj.prefix(1)) + String(noun.prefix(Int.random(in: 2...4, using: &rng)))).uppercased()
        return ("\(adj) \(noun)", symbol)
    }
}
