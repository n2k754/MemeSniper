import Foundation

/// Compact number formatting for a dense trading UI.
enum Fmt {
    /// "1.234" (SOL amounts).
    static func sol(_ value: Double, decimals: Int = 3) -> String {
        guard value.isFinite else { return "—" }
        return String(format: "%.\(decimals)f", value == 0 ? 0 : value)
    }

    /// "+1.234" / "-0.500".
    static func signedSOL(_ value: Double, decimals: Int = 3) -> String {
        guard value.isFinite else { return "—" }
        let rounded = abs(value) < 0.5 * pow(10, -Double(decimals)) ? 0 : value
        return (rounded > 0 ? "+" : rounded < 0 ? "-" : "") + String(format: "%.\(decimals)f", abs(rounded))
    }

    /// "+12.3%" / "-4.0%".
    static func percent(_ value: Double, decimals: Int = 1, signed: Bool = true) -> String {
        guard value.isFinite else { return "—" }
        let rounded = abs(value) < 0.5 * pow(10, -Double(decimals)) ? 0 : value
        let sign = signed ? (rounded > 0 ? "+" : rounded < 0 ? "-" : "") : (rounded < 0 ? "-" : "")
        return sign + String(format: "%.\(decimals)f%%", abs(rounded))
    }

    /// "$950", "$12.4K", "$3.21M", "$1.05B".
    static func usdCompact(_ value: Double) -> String {
        guard value.isFinite else { return "—" }
        let v = abs(value)
        let sign = value < 0 ? "-" : ""
        switch v {
        case 1e9...: return sign + String(format: "$%.2fB", v / 1e9)
        case 1e6...: return sign + String(format: "$%.2fM", v / 1e6)
        case 1e3...: return sign + String(format: "$%.1fK", v / 1e3)
        default: return sign + String(format: "$%.0f", v)
        }
    }

    static func usd(_ value: Double) -> String {
        guard value.isFinite else { return "—" }
        return String(format: value < 0 ? "-$%.2f" : "$%.2f", abs(value))
    }

    /// Tiny prices with subscript zero count, as on trading terminals: 0.0000001234 → "0.0₆1234".
    static func price(_ value: Double, significant: Int = 4) -> String {
        guard value.isFinite, value > 0 else { return value == 0 ? "0" : "—" }
        if value >= 1 { return String(format: "%.\(value >= 1000 ? 0 : 2)f", value) }
        let exponent = Int(floor(log10(value)))   // e.g. -7 for 1.2e-7
        let leadingZeros = -exponent - 1
        if leadingZeros < 4 {
            return String(format: "%.\(leadingZeros + significant)f", value)
        }
        let digits = Int((value * pow(10, Double(-exponent + significant - 1))).rounded())
        let digitString = String(min(digits, Int(pow(10, Double(significant))) - 1))
        return "0.0" + subscriptDigits(leadingZeros) + digitString
    }

    static func subscriptDigits(_ n: Int) -> String {
        let map: [Character: Character] = ["0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄",
                                           "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉"]
        return String(String(n).map { map[$0] ?? $0 })
    }

    /// "1.2K", "3.4M", "12" for token quantities.
    static func compact(_ value: Double) -> String {
        guard value.isFinite else { return "—" }
        let v = abs(value)
        switch v {
        case 1e12...: return String(format: "%.2fT", value / 1e12)
        case 1e9...: return String(format: "%.2fB", value / 1e9)
        case 1e6...: return String(format: "%.2fM", value / 1e6)
        case 1e3...: return String(format: "%.1fK", value / 1e3)
        case 1...: return String(format: "%.0f", value)
        default: return String(format: "%.4f", value)
        }
    }

    /// "42s", "17m", "5h", "3d".
    static func age(_ seconds: TimeInterval) -> String {
        let s = max(0, Int(seconds))
        switch s {
        case ..<60: return "\(s)s"
        case ..<3_600: return "\(s / 60)m"
        case ..<86_400: return "\(s / 3_600)h"
        default: return "\(s / 86_400)d"
        }
    }

    /// "4m 12s", "2h 05m".
    static func duration(_ seconds: TimeInterval) -> String {
        let s = max(0, Int(seconds))
        if s < 60 { return "\(s)s" }
        if s < 3_600 { return "\(s / 60)m \(String(format: "%02d", s % 60))s" }
        if s < 86_400 { return "\(s / 3_600)h \(String(format: "%02d", (s % 3_600) / 60))m" }
        return "\(s / 86_400)d \(String(format: "%02d", (s % 86_400) / 3_600))h"
    }

    static func shortAddress(_ address: String) -> String {
        guard address.count > 10 else { return address }
        return "\(address.prefix(4))…\(address.suffix(4))"
    }
}
