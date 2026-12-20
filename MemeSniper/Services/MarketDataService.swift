import Foundation
import Observation

/// Single source of market data for the app. Two providers behind one interface:
/// - `.simulated`: `MarketSimulator`, ticked every second; every token is labeled SIMULATED.
/// - `.dexScreener`: public DexScreener API polled every 10 s; real Solana tokens, labeled LIVE.
/// The UI always shows which provider produced the data.
@MainActor
@Observable
final class MarketDataService {
    private(set) var tokens: [Token] = []
    private(set) var prices: [String: Double] = [:]
    private(set) var source: MarketDataSource
    private(set) var solPriceUSD: Double = 180
    private(set) var lastUpdate: Date?
    private(set) var isLoading = false
    private(set) var lastError: String?
    /// Bumped whenever histories change, so charts can refresh.
    private(set) var revision = 0

    @ObservationIgnored private var simulator: MarketSimulator
    @ObservationIgnored private var liveTokens: [String: Token] = [:]
    @ObservationIgnored private var liveHistory: [String: [PricePoint]] = [:]
    @ObservationIgnored private var trackedLive: Set<String> = []
    @ObservationIgnored private var lastSolRefresh = Date.distantPast
    @ObservationIgnored private var liveTask: Task<Void, Never>?
    @ObservationIgnored private var dex = DexScreenerClient()

    /// Addresses that must stay in the feed (open positions).
    @ObservationIgnored var pinnedAddresses: () -> Set<String> = { [] }
    /// Receives launches and rug pulls (simulated) or newly discovered tokens (live).
    @ObservationIgnored var onEvents: ([MarketEvent]) -> Void = { _ in }

    static let livePollInterval: UInt64 = 10
    static let maxLiveHistory = 2_000

    init(source: MarketDataSource) {
        self.source = source
        let now = Date()
        simulator = MarketSimulator(seed: UInt64(now.timeIntervalSince1970), now: now)
        if source == .simulated { publishSimulated(now: now) } else { startLivePolling() }
    }

    // MARK: Provider switching

    func setSource(_ newSource: MarketDataSource) {
        guard newSource != source else { return }
        source = newSource
        lastError = nil
        tokens = []
        prices = [:]
        if newSource == .simulated {
            liveTask?.cancel()
            liveTask = nil
            publishSimulated(now: Date())
        } else {
            startLivePolling()
        }
    }

    // MARK: Queries

    func token(_ address: String) -> Token? {
        source == .simulated ? simulator.token(address) : liveTokens[address]
    }

    func history(for address: String) -> [PricePoint] {
        source == .simulated ? simulator.history(for: address) : (liveHistory[address] ?? [])
    }

    /// Keeps a live token in the polling set (e.g. after opening it from search).
    func track(_ token: Token) {
        guard token.source == .dexScreener else { return }
        trackedLive.insert(token.address)
        if liveTokens[token.address] == nil {
            liveTokens[token.address] = token
            appendLiveHistory(token, previous: nil, at: Date())
            publishLive()
        }
    }

    /// Search: local filter for simulated data, DexScreener search for live data.
    func search(_ query: String) async -> [Token] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return tokens }
        if source == .simulated { return tokens.matching(search: q) }
        do {
            let pairs = try await dex.search(q)
            return DexScreenerClient.tokens(from: pairs, solPriceUSD: solPriceUSD, detectedAt: Date(), previous: liveTokens)
                .sorted { $0.liquidityUSD > $1.liquidityUSD }
        } catch {
            lastError = error.localizedDescription
            return tokens.matching(search: q)
        }
    }

    // MARK: Simulation

    /// Advances the simulator; called every second by the app loop.
    func tick(now: Date) {
        guard source == .simulated else { return }
        let events = simulator.tick(now: now)
        simulator.prune(keeping: pinnedAddresses())
        publishSimulated(now: now)
        if !events.isEmpty { onEvents(events) }
    }

    private func publishSimulated(now: Date) {
        tokens = simulator.tokens
        prices = Dictionary(tokens.map { ($0.address, $0.priceSOL) }, uniquingKeysWith: { a, _ in a })
        solPriceUSD = simulator.solPriceUSD
        lastUpdate = now
        revision &+= 1
    }

    // MARK: Live polling

    private func startLivePolling() {
        liveTask?.cancel()
        liveTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refreshLive()
                try? await Task.sleep(nanoseconds: Self.livePollInterval * 1_000_000_000)
            }
        }
    }

    func refreshLive() async {
        guard source == .dexScreener, !isLoading else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            let now = Date()
            if now.timeIntervalSince(lastSolRefresh) > 60 {
                solPriceUSD = try await dex.solPriceUSD()
                lastSolRefresh = now
            }
            let latest = try await dex.latestSolanaTokenAddresses()
            var wanted = Array(latest.prefix(30))
            for address in trackedLive.union(pinnedAddresses()) where !wanted.contains(address) && Base58.isValidSolanaAddress(address) {
                wanted.append(address)
            }
            let pairs = try await dex.pairs(forTokens: wanted)
            let fresh = DexScreenerClient.tokens(from: pairs, solPriceUSD: solPriceUSD, detectedAt: now, previous: liveTokens)
            guard source == .dexScreener else { return }   // provider switched while awaiting

            let isFirstLoad = liveTokens.isEmpty
            var events: [MarketEvent] = []
            for token in fresh {
                let previous = liveTokens[token.address]
                if previous == nil && !isFirstLoad { events.append(.newToken(token)) }
                appendLiveHistory(token, previous: previous, at: now)
                liveTokens[token.address] = token
            }
            pruneLive(keeping: Set(wanted))
            lastError = nil
            lastUpdate = now
            publishLive()
            if !events.isEmpty { onEvents(events) }
        } catch is CancellationError {
            return
        } catch {
            lastError = "Live data unavailable: \(error.localizedDescription)"
        }
    }

    private func appendLiveHistory(_ token: Token, previous: Token?, at now: Date) {
        // Interval volume estimated from the change of the 24 h volume between two polls.
        let volume = previous.map { max(0, token.volume24hUSD - $0.volume24hUSD) } ?? 0
        var history = liveHistory[token.address] ?? []
        history.append(PricePoint(timestamp: now, priceSOL: token.priceSOL, volumeUSD: volume))
        if history.count > Self.maxLiveHistory { history.removeFirst(history.count - Self.maxLiveHistory) }
        liveHistory[token.address] = history
    }

    private func pruneLive(keeping wanted: Set<String>) {
        guard liveTokens.count > 80 else { return }
        let keep = wanted.union(pinnedAddresses()).union(trackedLive)
        let removable = liveTokens.values.filter { !keep.contains($0.address) }.sorted { $0.detectedAt < $1.detectedAt }
        for token in removable.prefix(liveTokens.count - 80) {
            liveTokens[token.address] = nil
            liveHistory[token.address] = nil
        }
    }

    private func publishLive() {
        tokens = liveTokens.values.sorted { $0.detectedAt > $1.detectedAt }
        prices = Dictionary(tokens.map { ($0.address, $0.priceSOL) }, uniquingKeysWith: { a, _ in a })
        revision &+= 1
    }
}
