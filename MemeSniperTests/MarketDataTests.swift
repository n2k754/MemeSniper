import XCTest
#if SWIFT_PACKAGE
@testable import MemeSniperCore
#else
@testable import MemeSniper
#endif

final class MarketSimulatorTests: XCTestCase {
    let t0 = Fixtures.t0

    func testBootstrapProducesSimulatedTokensWithHistory() {
        let sim = MarketSimulator(seed: 1, now: t0, initialTokenCount: 10)
        XCTAssertEqual(sim.tokens.count, 10)
        for token in sim.tokens {
            XCTAssertEqual(token.source, .simulated)
            XCTAssertTrue(token.address.hasPrefix("SIM"))
            XCTAssertFalse(Base58.isValidSolanaAddress(token.address), "simulated mints must never be valid on-chain addresses")
            XCTAssertGreaterThan(token.priceSOL, 0)
            XCTAssertGreaterThan(token.liquidityUSD, 0)
            XCTAssertFalse(sim.history(for: token.address).isEmpty)
            XCTAssertLessThanOrEqual(token.createdAt, t0)
        }
    }

    func testSameSeedIsDeterministic() {
        let a = MarketSimulator(seed: 77, now: t0, initialTokenCount: 5)
        let b = MarketSimulator(seed: 77, now: t0, initialTokenCount: 5)
        a.tick(now: t0.addingTimeInterval(30))
        b.tick(now: t0.addingTimeInterval(30))
        XCTAssertEqual(a.tokens, b.tokens)
    }

    func testTicksKeepPricesValidAndLaunchTokens() {
        let sim = MarketSimulator(seed: 3, now: t0, initialTokenCount: 8)
        sim.launchProbability = 0.2
        var launched = 0
        var now = t0
        for _ in 0..<600 {
            now = now.addingTimeInterval(1)
            for event in sim.tick(now: now) { if case .newToken = event { launched += 1 } }
        }
        XCTAssertGreaterThan(launched, 50)
        for token in sim.tokens {
            XCTAssertTrue(token.priceSOL.isFinite && token.priceSOL > 0)
            XCTAssertTrue(token.marketCapUSD.isFinite)
            XCTAssertGreaterThanOrEqual(token.txns5m.buys, 0)
        }
        XCTAssertGreaterThan(sim.tokens.count, 8)
    }

    func testPruneKeepsHeldTokens() {
        let sim = MarketSimulator(seed: 4, now: t0, initialTokenCount: 30)
        sim.maxTokens = 10
        let oldest = sim.tokens.min { $0.createdAt < $1.createdAt }!.address
        sim.prune(keeping: [oldest])
        XCTAssertEqual(sim.tokens.count, 10)
        XCTAssertNotNil(sim.token(oldest))
    }

    func testHistoryIsBounded() {
        let sim = MarketSimulator(seed: 9, now: t0, initialTokenCount: 3)
        var now = t0
        for _ in 0..<20 { now = now.addingTimeInterval(300); sim.tick(now: now) }
        for token in sim.tokens { XCTAssertLessThanOrEqual(sim.history(for: token.address).count, MarketSimulator.maxTicks) }
    }
}

final class DexScreenerTests: XCTestCase {
    static let pairJSON = """
    [{"chainId":"solana","dexId":"raydium","pairAddress":"PAIR1",
      "baseToken":{"address":"7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr","name":"Real Token","symbol":"REAL"},
      "quoteToken":{"address":"So11111111111111111111111111111111111111112","name":"Wrapped SOL","symbol":"SOL"},
      "priceNative":"0.0000012","priceUsd":"0.000216",
      "txns":{"m5":{"buys":30,"sells":12},"h24":{"buys":900,"sells":700}},
      "volume":{"h24":250000,"m5":4000},"priceChange":{"m5":12.5,"h1":-3,"h24":80},
      "liquidity":{"usd":60000,"base":1,"quote":2},"fdv":216000,"marketCap":200000,
      "pairCreatedAt":1765990000000,"info":{"imageUrl":"https://example.com/i.png"}},
     {"chainId":"solana","dexId":"meteora","pairAddress":"PAIR2",
      "baseToken":{"address":"7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr","name":"Real Token","symbol":"REAL"},
      "quoteToken":{"address":"EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v","name":"USD Coin","symbol":"USDC"},
      "priceNative":"0.000216","priceUsd":"0.000217","liquidity":{"usd":900}},
     {"chainId":"ethereum","dexId":"uniswap","pairAddress":"X",
      "baseToken":{"address":"0xabc","name":"Eth","symbol":"E"},"quoteToken":{"address":"0xdef"},"priceUsd":"1"}]
    """

    func testMappingKeepsMostLiquidSolanaPairAndMarksLive() throws {
        let pairs = try JSONDecoder().decode([DexScreenerClient.Pair].self, from: Data(Self.pairJSON.utf8))
        let tokens = DexScreenerClient.tokens(from: pairs, solPriceUSD: 180, detectedAt: Fixtures.t0)
        XCTAssertEqual(tokens.count, 1)
        let t = try XCTUnwrap(tokens.first)
        XCTAssertEqual(t.symbol, "REAL")
        XCTAssertEqual(t.source, .dexScreener)
        XCTAssertEqual(t.pairAddress, "PAIR1")
        XCTAssertClose(t.priceSOL, 0.0000012)       // SOL-quoted pair uses priceNative
        XCTAssertClose(t.liquidityUSD, 60_000)
        XCTAssertEqual(t.txns5m, TxnCounts(buys: 30, sells: 12))
        XCTAssertClose(t.priceChange5m, 12.5)
        XCTAssertEqual(t.createdAt, Date(timeIntervalSince1970: 1_765_990_000))
        XCTAssertNil(t.mintAuthorityRevoked, "unknown risk inputs stay unknown")
        XCTAssertTrue(Base58.isValidSolanaAddress(t.address))
    }

    func testClientRequestsAndSolPrice() async throws {
        let solPairs = """
        [{"chainId":"solana","baseToken":{"address":"So11111111111111111111111111111111111111112","symbol":"SOL"},
          "quoteToken":{"address":"EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"},"priceUsd":"187.5","liquidity":{"usd":9000000}},
         {"chainId":"solana","baseToken":{"address":"So11111111111111111111111111111111111111112","symbol":"SOL"},
          "quoteToken":{"address":"Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"},"priceUsd":"150","liquidity":{"usd":10}}]
        """
        let transport = MockTransport([solPairs])
        let client = DexScreenerClient(transport: transport)
        let price = try await client.solPriceUSD()
        XCTAssertEqual(price, 187.5)
        XCTAssertEqual(transport.requests.first?.url?.path, "/tokens/v1/solana/So11111111111111111111111111111111111111112")
    }

    func testRiskAnalyzerReportsUnknownForLiveTokens() throws {
        let pairs = try JSONDecoder().decode([DexScreenerClient.Pair].self, from: Data(Self.pairJSON.utf8))
        let token = try XCTUnwrap(DexScreenerClient.tokens(from: pairs, solPriceUSD: 180, detectedAt: Fixtures.t0).first)
        let indicators = RiskAnalyzer.indicators(for: token, now: Fixtures.t0)
        XCTAssertEqual(indicators.first { $0.title == "Mint authority" }?.level, .unknown)
        XCTAssertEqual(indicators.first { $0.title == "Liquidity" }?.level, .low)
    }
}

final class FormattingTests: XCTestCase {
    func testPriceSubscriptNotation() {
        XCTAssertEqual(Fmt.price(0.0000001234), "0.0₆1234")
        XCTAssertEqual(Fmt.price(0.01234), "0.01234")
        XCTAssertEqual(Fmt.price(2.5), "2.50")
        XCTAssertEqual(Fmt.price(0), "0")
    }

    func testSignedAndCompact() {
        XCTAssertEqual(Fmt.signedSOL(1.23456), "+1.235")
        XCTAssertEqual(Fmt.signedSOL(-0.5), "-0.500")
        XCTAssertEqual(Fmt.signedSOL(-0.0001), "0.000")
        XCTAssertEqual(Fmt.percent(12.34), "+12.3%")
        XCTAssertEqual(Fmt.usdCompact(1_234_567), "$1.23M")
        XCTAssertEqual(Fmt.usdCompact(950), "$950")
        XCTAssertEqual(Fmt.age(42), "42s")
        XCTAssertEqual(Fmt.age(3_700), "1h")
        XCTAssertEqual(Fmt.duration(125), "2m 05s")
        XCTAssertEqual(Fmt.shortAddress("So11111111111111111111111111111111111111112"), "So11…1112")
    }
}
