import Foundation

enum RiskLevel: Int, Codable, Comparable {
    case low = 0
    case medium = 1
    case high = 2
    case unknown = 3

    static func < (lhs: RiskLevel, rhs: RiskLevel) -> Bool { lhs.rawValue < rhs.rawValue }

    var title: String {
        switch self {
        case .low: return "LOW"
        case .medium: return "MEDIUM"
        case .high: return "HIGH"
        case .unknown: return "UNKNOWN"
        }
    }
}

struct RiskIndicator: Identifiable, Hashable {
    var id: String { title }
    let title: String
    let detail: String
    let level: RiskLevel
}

/// Heuristic risk flags. Unknown inputs are reported as unknown, never guessed.
enum RiskAnalyzer {
    static func indicators(for token: Token, now: Date) -> [RiskIndicator] {
        var out: [RiskIndicator] = []

        let liq = token.liquidityUSD
        out.append(RiskIndicator(
            title: "Liquidity",
            detail: "$\(Int(liq)) in pool",
            level: liq < 10_000 ? .high : (liq < 50_000 ? .medium : .low)))

        let ageMin = token.age(at: now) / 60
        out.append(RiskIndicator(
            title: "Token age",
            detail: ageMin < 60 ? "\(Int(ageMin)) min old" : "\(Int(ageMin / 60)) h old",
            level: ageMin < 10 ? .high : (ageMin < 120 ? .medium : .low)))

        let mcapToLiq = liq > 0 ? token.marketCapUSD / liq : .infinity
        out.append(RiskIndicator(
            title: "Mcap / liquidity",
            detail: mcapToLiq.isFinite ? String(format: "%.1fx", mcapToLiq) : "no liquidity",
            level: mcapToLiq > 20 ? .high : (mcapToLiq > 8 ? .medium : .low)))

        let ratio = token.txns5m.buyRatio
        out.append(RiskIndicator(
            title: "Sell pressure (5m)",
            detail: "\(token.txns5m.buys) buys / \(token.txns5m.sells) sells",
            level: ratio < 0.4 ? .high : (ratio < 0.5 ? .medium : .low)))

        if let top = token.topHoldersPercent {
            out.append(RiskIndicator(title: "Top 10 holders", detail: String(format: "%.0f%% of supply", top),
                                     level: top > 40 ? .high : (top > 25 ? .medium : .low)))
        } else {
            out.append(RiskIndicator(title: "Top 10 holders", detail: "Not provided by data source", level: .unknown))
        }

        out.append(flag("Mint authority", token.mintAuthorityRevoked, ok: "Revoked", bad: "Active — supply can grow"))
        out.append(flag("Freeze authority", token.freezeAuthorityRevoked, ok: "Revoked", bad: "Active — wallets can be frozen"))
        out.append(flag("LP burned", token.lpBurned, ok: "Burned", bad: "Not burned — liquidity can be pulled"))
        return out
    }

    static func overall(for token: Token, now: Date) -> RiskLevel {
        let known = indicators(for: token, now: now).map(\.level).filter { $0 != .unknown }
        let highs = known.filter { $0 == .high }.count
        if highs >= 2 { return .high }
        if highs == 1 || known.filter({ $0 == .medium }).count >= 2 { return .medium }
        return .low
    }

    private static func flag(_ title: String, _ value: Bool?, ok: String, bad: String) -> RiskIndicator {
        guard let value else { return RiskIndicator(title: title, detail: "Not provided by data source", level: .unknown) }
        return RiskIndicator(title: title, detail: value ? ok : bad, level: value ? .low : .high)
    }
}
