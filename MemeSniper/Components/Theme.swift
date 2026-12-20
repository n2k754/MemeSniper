import SwiftUI

extension Color {
    init(hex: UInt32, opacity: Double = 1) {
        self.init(.sRGB,
                  red: Double((hex >> 16) & 0xFF) / 255,
                  green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255,
                  opacity: opacity)
    }
}

/// Fixed brand colors.
enum Theme {
    static let green = Color(hex: 0x00E599)
    static let red = Color(hex: 0xFF465C)
    static let amber = Color(hex: 0xFFB547)
    static let blue = Color(hex: 0x4C8DFF)
    static let purple = Color(hex: 0x9B7BFF)
    static let textPrimary = Color.white
    static let textSecondary = Color(hex: 0x8A94A6)
    static let textTertiary = Color(hex: 0x5B6472)

    static let corner: CGFloat = 12
    static let smallCorner: CGFloat = 8

    static func pnlColor(_ value: Double) -> Color {
        value > 0.0000001 ? green : (value < -0.0000001 ? red : textSecondary)
    }
}

/// Background colors, switchable between the terminal dark theme and pure OLED black.
struct Palette: Equatable {
    var background: Color
    var backgroundSecondary: Color
    var card: Color
    var border: Color

    static let terminal = Palette(background: Color(hex: 0x080A0D), backgroundSecondary: Color(hex: 0x101318),
                                  card: Color(hex: 0x151A20), border: Color(hex: 0x252C35))
    static let oled = Palette(background: .black, backgroundSecondary: Color(hex: 0x07090B),
                              card: Color(hex: 0x0E1115), border: Color(hex: 0x1C222A))

    static func of(_ theme: AppTheme) -> Palette { theme == .oled ? .oled : .terminal }
}

private struct PaletteKey: EnvironmentKey { static let defaultValue = Palette.terminal }
private struct CompactKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    var palette: Palette {
        get { self[PaletteKey.self] }
        set { self[PaletteKey.self] = newValue }
    }

    var compact: Bool {
        get { self[CompactKey.self] }
        set { self[CompactKey.self] = newValue }
    }
}

extension Font {
    /// Numeric text with fixed-width digits so live values do not jitter.
    static func num(_ size: CGFloat, _ weight: Font.Weight = .semibold) -> Font {
        .system(size: size, weight: weight).monospacedDigit()
    }

    static func mono(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight, design: .monospaced)
    }

    static func label(_ size: CGFloat = 10) -> Font { .system(size: size, weight: .semibold) }
}

struct CardModifier: ViewModifier {
    @Environment(\.palette) private var palette
    @Environment(\.compact) private var compact
    var padding: CGFloat?

    func body(content: Content) -> some View {
        content
            .padding(padding ?? (compact ? 10 : 14))
            .background(palette.card, in: RoundedRectangle(cornerRadius: Theme.corner, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.corner, style: .continuous).stroke(palette.border, lineWidth: 0.5))
    }
}

extension View {
    func card(padding: CGFloat? = nil) -> some View { modifier(CardModifier(padding: padding)) }

    /// Uppercase micro label used above values.
    func microLabel() -> some View {
        self.font(.label(10)).foregroundStyle(Theme.textTertiary).textCase(.uppercase).tracking(0.6)
    }
}
