import Foundation
import XCTest
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if SWIFT_PACKAGE
@testable import MemeSniperCore
#else
@testable import MemeSniper
#endif

enum Fixtures {
    static let t0 = Date(timeIntervalSince1970: 1_766_000_000)

    static func ref(_ symbol: String = "TEST") -> TokenRef {
        TokenRef(address: "SIM" + symbol, symbol: symbol, name: "\(symbol) Token")
    }

    static func token(_ symbol: String = "TEST", price: Double = 1e-6, liquidity: Double = 50_000, volume: Double = 100_000,
                      change5m: Double = 20, buys: Int = 40, sells: Int = 20, ageMinutes: Double = 5,
                      now: Date = t0, source: MarketDataSource = .simulated, address: String? = nil) -> Token {
        Token(address: address ?? "SIM" + symbol, name: "\(symbol) Token", symbol: symbol, imageURL: nil, pairAddress: nil,
              dexID: nil, createdAt: now.addingTimeInterval(-ageMinutes * 60), detectedAt: now, priceSOL: price,
              priceUSD: price * 180, marketCapUSD: price * 180 * 1e9, liquidityUSD: liquidity, volume24hUSD: volume,
              volume5mUSD: volume / 10, priceChange5m: change5m, priceChange1h: change5m, priceChange24h: change5m,
              txns5m: TxnCounts(buys: buys, sells: sells), txns24h: TxnCounts(buys: buys * 10, sells: sells * 10),
              source: source, decimals: 6, topHoldersPercent: 20, mintAuthorityRevoked: true,
              freezeAuthorityRevoked: true, lpBurned: true)
    }

    static func engine(balance: Double = 10, fee: Double = 0.001, slippage: Double = 1) -> PaperTradingEngine {
        PaperTradingEngine(state: PortfolioState(startingBalanceSOL: balance, now: t0),
                           execution: ExecutionSettings(slippagePercent: slippage, feeSOL: fee))
    }
}

/// Returns canned responses and records requests.
final class MockTransport: HTTPTransport {
    var responses: [Data]
    private(set) var requests: [URLRequest] = []

    init(_ responses: [String]) { self.responses = responses.map { Data($0.utf8) } }

    func send(_ request: URLRequest) async throws -> Data {
        requests.append(request)
        guard !responses.isEmpty else { throw HTTPError.invalidResponse }
        return responses.removeFirst()
    }

    func jsonBody(_ index: Int) -> [String: Any]? {
        guard let body = requests[index].httpBody else { return nil }
        return try? JSONSerialization.jsonObject(with: body) as? [String: Any]
    }
}

func XCTAssertClose(_ a: Double, _ b: Double, accuracy: Double = 1e-9, _ message: String = "", file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertEqual(a, b, accuracy: accuracy, message, file: file, line: line)
}
