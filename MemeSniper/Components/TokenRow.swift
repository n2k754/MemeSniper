import SwiftUI

/// Token logo: remote image for live tokens, generated monogram otherwise.
struct TokenAvatar: View {
    let symbol: String
    let address: String
    var imageURL: URL?
    var size: CGFloat = 36

    private var color: Color {
        let palette: [Color] = [Theme.green, Theme.blue, Theme.purple, Theme.amber, Color(hex: 0xFF7AB6), Color(hex: 0x3DD6F5)]
        let hash = address.unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) & 0x7FFF_FFFF }
        return palette[hash % palette.count]
    }

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
                .fill(color.opacity(0.16))
            Text(String(symbol.prefix(2)))
                .font(.system(size: size * 0.36, weight: .heavy))
                .foregroundStyle(color)
            if let imageURL {
                AsyncImage(url: imageURL) { phase in
                    if let image = phase.image { image.resizable().scaledToFill() } else { Color.clear }
                }
                .clipShape(RoundedRectangle(cornerRadius: size * 0.28, style: .continuous))
            }
        }
        .frame(width: size, height: size)
        .overlay(RoundedRectangle(cornerRadius: size * 0.28, style: .continuous).stroke(color.opacity(0.35), lineWidth: 0.5))
    }
}

/// Dense scanner row: identity, age, price, market cap, liquidity, volume, change and activity.
struct TokenRow: View {
    let token: Token
    let now: Date
    var held = false
    @Environment(\.compact) private var compact
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(spacing: compact ? 6 : 8) {
            HStack(alignment: .center, spacing: 10) {
                TokenAvatar(symbol: token.symbol, address: token.address, imageURL: token.imageURL, size: compact ? 30 : 36)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Text(token.symbol).font(.system(size: 14, weight: .bold)).foregroundStyle(Theme.textPrimary).lineLimit(1)
                        Text(Fmt.age(token.age(at: now)))
                            .font(.num(10, .semibold))
                            .foregroundStyle(token.age(at: now) < 600 ? Theme.green : Theme.textSecondary)
                        if held { Image(systemName: "briefcase.fill").font(.system(size: 9)).foregroundStyle(Theme.green) }
                    }
                    HStack(spacing: 5) {
                        Text(token.name).font(.system(size: 11)).foregroundStyle(Theme.textSecondary).lineLimit(1)
                        Text(Fmt.shortAddress(token.address)).font(.mono(9)).foregroundStyle(Theme.textTertiary)
                    }
                }
                Spacer(minLength: 4)
                VStack(alignment: .trailing, spacing: 3) {
                    Text(Fmt.usdCompact(token.marketCapUSD))
                        .font(.num(14, .bold))
                        .foregroundStyle(Theme.textPrimary)
                    PNLBadge(percent: token.priceChange5m, size: 10)
                }
            }
            HStack(spacing: 0) {
                metric("PRICE", Fmt.price(token.priceSOL))
                metric("LIQ", Fmt.usdCompact(token.liquidityUSD))
                metric("VOL", Fmt.usdCompact(token.volume24hUSD))
                activity
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, compact ? 8 : 10)
        .background(palette.card, in: RoundedRectangle(cornerRadius: Theme.corner, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.corner, style: .continuous)
            .stroke(held ? Theme.green.opacity(0.35) : palette.border, lineWidth: 0.5))
    }

    private func metric(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(label).font(.label(8)).foregroundStyle(Theme.textTertiary)
            Text(value).font(.num(11, .medium)).foregroundStyle(Theme.textPrimary).lineLimit(1).minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var activity: some View {
        VStack(alignment: .trailing, spacing: 2) {
            Text("TXNS 5M").font(.label(8)).foregroundStyle(Theme.textTertiary)
            HStack(spacing: 3) {
                Text("\(token.txns5m.buys)").foregroundStyle(Theme.green)
                Text("/").foregroundStyle(Theme.textTertiary)
                Text("\(token.txns5m.sells)").foregroundStyle(Theme.red)
            }
            .font(.num(11, .semibold))
            GeometryReader { geo in
                HStack(spacing: 1) {
                    Rectangle().fill(Theme.green).frame(width: geo.size.width * token.txns5m.buyRatio)
                    Rectangle().fill(Theme.red)
                }
            }
            .frame(width: 54, height: 2)
            .clipShape(Capsule())
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}
