import SwiftUI

/// Colored percent change pill.
struct PNLBadge: View {
    let percent: Double
    var size: CGFloat = 11
    var filled = true

    var body: some View {
        let color = Theme.pnlColor(percent)
        HStack(spacing: 2) {
            if abs(percent) > 0.0001 {
                Image(systemName: percent > 0 ? "arrowtriangle.up.fill" : "arrowtriangle.down.fill")
                    .font(.system(size: size * 0.6))
            }
            Text(Fmt.percent(percent))
                .font(.num(size, .semibold))
                .contentTransition(.numericText(value: percent))
        }
        .foregroundStyle(color)
        .padding(.horizontal, filled ? 6 : 0)
        .padding(.vertical, filled ? 3 : 0)
        .background(filled ? color.opacity(0.12) : .clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
    }
}

/// Signed SOL amount colored by sign.
struct SOLAmount: View {
    let value: Double
    var size: CGFloat = 13
    var signed = true
    var decimals = 3

    var body: some View {
        HStack(spacing: 3) {
            Text(signed ? Fmt.signedSOL(value, decimals: decimals) : Fmt.sol(value, decimals: decimals))
                .font(.num(size, .semibold))
                .contentTransition(.numericText(value: value))
            Text("SOL").font(.system(size: size * 0.7, weight: .medium)).foregroundStyle(Theme.textSecondary)
        }
        .foregroundStyle(signed ? Theme.pnlColor(value) : Theme.textPrimary)
    }
}

/// "PAPER" / "LIVE" / "SIMULATED DATA" style tag.
struct Tag: View {
    let text: String
    var color: Color = Theme.textSecondary
    var icon: String?

    var body: some View {
        HStack(spacing: 3) {
            if let icon { Image(systemName: icon).font(.system(size: 8, weight: .bold)) }
            Text(text).font(.system(size: 9, weight: .bold)).tracking(0.5)
        }
        .foregroundStyle(color)
        .padding(.horizontal, 6)
        .padding(.vertical, 3)
        .background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).stroke(color.opacity(0.25), lineWidth: 0.5))
    }
}

struct DataSourceTag: View {
    let source: MarketDataSource

    var body: some View {
        Tag(text: source.badge, color: source.isLive ? Theme.blue : Theme.amber,
            icon: source.isLive ? "dot.radiowaves.left.and.right" : "testtube.2")
    }
}

struct ModeTag: View {
    let mode: TradingMode

    var body: some View {
        Tag(text: mode.title, color: mode == .live ? Theme.red : Theme.textSecondary,
            icon: mode == .live ? "bolt.fill" : "doc.text")
    }
}
