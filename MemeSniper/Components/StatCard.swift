import SwiftUI

/// Small labeled metric.
struct StatCard: View {
    let title: String
    let value: String
    var valueColor: Color = Theme.textPrimary
    var subtitle: String?
    var subtitleColor: Color = Theme.textSecondary
    var icon: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                if let icon { Image(systemName: icon).font(.system(size: 9, weight: .semibold)).foregroundStyle(Theme.textTertiary) }
                Text(title).microLabel()
            }
            Text(value)
                .font(.num(15, .semibold))
                .foregroundStyle(valueColor)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            if let subtitle {
                Text(subtitle).font(.num(10, .medium)).foregroundStyle(subtitleColor).lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(padding: 10)
    }
}

/// Label / value row used in dense stat grids.
struct StatRow: View {
    let label: String
    let value: String
    var valueColor: Color = Theme.textPrimary
    var mono = false

    var body: some View {
        HStack {
            Text(label).font(.system(size: 12)).foregroundStyle(Theme.textSecondary)
            Spacer(minLength: 8)
            Text(value)
                .font(mono ? .mono(12) : .num(12, .medium))
                .foregroundStyle(valueColor)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .padding(.vertical, 3)
    }
}

struct SectionHeader: View {
    let title: String
    var trailing: String?
    var action: (() -> Void)?

    var body: some View {
        HStack {
            Text(title).font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.textPrimary).tracking(0.3)
            Spacer()
            if let trailing {
                if let action {
                    Button(trailing) { Haptics.tap(); action() }
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.green)
                } else {
                    Text(trailing).font(.system(size: 11, weight: .medium)).foregroundStyle(Theme.textTertiary)
                }
            }
        }
        .padding(.horizontal, 2)
    }
}

/// Selectable filter chip.
struct Chip: View {
    let title: String
    let selected: Bool
    var action: () -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        Button {
            Haptics.selection()
            action()
        } label: {
            Text(title)
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(selected ? Color.black : Theme.textSecondary)
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(selected ? Theme.green : palette.card, in: Capsule())
                .overlay(Capsule().stroke(selected ? .clear : palette.border, lineWidth: 0.5))
        }
        .buttonStyle(.plain)
    }
}

/// Empty state for lists.
struct EmptyStateView: View {
    let icon: String
    let title: String
    var message: String?

    var body: some View {
        VStack(spacing: 8) {
            Image(systemName: icon).font(.system(size: 26, weight: .light)).foregroundStyle(Theme.textTertiary)
            Text(title).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.textSecondary)
            if let message {
                Text(message).font(.system(size: 12)).foregroundStyle(Theme.textTertiary).multilineTextAlignment(.center)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 28)
    }
}

/// Primary action button (green for buy, red for sell).
struct ActionButtonStyle: ButtonStyle {
    var color: Color = Theme.green
    var foreground: Color = .black

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 15, weight: .bold))
            .foregroundStyle(foreground)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 13)
            .background(color.opacity(configuration.isPressed ? 0.75 : 1), in: RoundedRectangle(cornerRadius: Theme.corner, style: .continuous))
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
