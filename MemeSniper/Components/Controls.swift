import SwiftUI

/// Numeric setting: label, editable value, − / + buttons, clamped to `range`.
struct ParameterRow: View {
    let title: String
    var subtitle: String?
    @Binding var value: Double
    var step: Double
    var range: ClosedRange<Double>
    var unit: String = ""
    var decimals: Int = 2
    @Environment(\.palette) private var palette
    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.textPrimary)
                if let subtitle { Text(subtitle).font(.system(size: 10)).foregroundStyle(Theme.textTertiary) }
            }
            Spacer(minLength: 6)
            stepButton("minus") { set(value - step) }
            HStack(spacing: 2) {
                TextField("", value: Binding(get: { value }, set: { set($0) }),
                          format: .number.precision(.fractionLength(0...decimals)))
                    .keyboardType(decimals == 0 ? .numberPad : .decimalPad)
                    .multilineTextAlignment(.trailing)
                    .font(.num(13, .semibold))
                    .foregroundStyle(Theme.textPrimary)
                    .focused($focused)
                    .frame(minWidth: 44, maxWidth: 80)
                if !unit.isEmpty { Text(unit).font(.system(size: 11, weight: .medium)).foregroundStyle(Theme.textSecondary) }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .background(palette.backgroundSecondary, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).stroke(focused ? Theme.green.opacity(0.6) : palette.border, lineWidth: 0.5))
            stepButton("plus") { set(value + step) }
        }
        .padding(.vertical, 5)
    }

    private func set(_ newValue: Double) {
        guard newValue.isFinite else { return }
        let clamped = min(max(newValue, range.lowerBound), range.upperBound)
        let scale = pow(10, Double(decimals))
        value = (clamped * scale).rounded() / scale
    }

    private func stepButton(_ icon: String, action: @escaping () -> Void) -> some View {
        Button {
            Haptics.selection()
            action()
        } label: {
            Image(systemName: icon)
                .font(.system(size: 11, weight: .bold))
                .foregroundStyle(Theme.textSecondary)
                .frame(width: 28, height: 28)
                .background(palette.backgroundSecondary, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).stroke(palette.border, lineWidth: 0.5))
        }
        .buttonStyle(.plain)
    }
}

/// Integer variant of `ParameterRow`.
struct IntParameterRow: View {
    let title: String
    var subtitle: String?
    @Binding var value: Int
    var range: ClosedRange<Int>

    var body: some View {
        ParameterRow(title: title, subtitle: subtitle,
                     value: Binding(get: { Double(value) }, set: { value = Int($0.rounded()) }),
                     step: 1, range: Double(range.lowerBound)...Double(range.upperBound), decimals: 0)
    }
}

struct ToggleRow: View {
    let title: String
    var subtitle: String?
    @Binding var isOn: Bool
    var tint: Color = Theme.green

    var body: some View {
        Toggle(isOn: Binding(get: { isOn }, set: { Haptics.selection(); isOn = $0 })) {
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.textPrimary)
                if let subtitle { Text(subtitle).font(.system(size: 10)).foregroundStyle(Theme.textTertiary) }
            }
        }
        .tint(tint)
        .padding(.vertical, 4)
    }
}

/// Thin divider in the palette's border color.
struct Hairline: View {
    @Environment(\.palette) private var palette
    var body: some View { Rectangle().fill(palette.border).frame(height: 0.5) }
}

/// Grouped settings block with an uppercase title.
struct SettingsSection<Content: View>: View {
    let title: String
    var footer: String?
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).microLabel().padding(.leading, 4)
            VStack(spacing: 2) { content }.card(padding: 12)
            if let footer {
                Text(footer).font(.system(size: 10)).foregroundStyle(Theme.textTertiary).padding(.horizontal, 4)
            }
        }
    }
}

/// Screen title row used instead of navigation bars on root screens.
struct ScreenHeader<Trailing: View>: View {
    let title: String
    var subtitle: String?
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(alignment: .center) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 22, weight: .heavy)).foregroundStyle(Theme.textPrimary).tracking(0.5)
                if let subtitle { Text(subtitle).font(.system(size: 11, weight: .medium)).foregroundStyle(Theme.textSecondary) }
            }
            Spacer()
            trailing
        }
        .padding(.top, 6)
    }
}

/// Two- or three-way segmented control in terminal style.
struct SegmentedTabs<T: Hashable>: View {
    let options: [(T, String)]
    @Binding var selection: T
    @Environment(\.palette) private var palette
    @Namespace private var ns

    var body: some View {
        HStack(spacing: 2) {
            ForEach(options, id: \.0) { option in
                Button {
                    Haptics.selection()
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.85)) { selection = option.0 }
                } label: {
                    Text(option.1)
                        .font(.system(size: 12, weight: .bold))
                        .tracking(0.4)
                        .foregroundStyle(selection == option.0 ? Theme.textPrimary : Theme.textTertiary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .background {
                            if selection == option.0 {
                                RoundedRectangle(cornerRadius: 8, style: .continuous).fill(palette.border)
                                    .matchedGeometryEffect(id: "seg", in: ns)
                            }
                        }
                }
                .buttonStyle(.plain)
            }
        }
        .padding(3)
        .background(palette.card, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.border, lineWidth: 0.5))
    }
}

/// Status pill with a colored dot.
struct StatusPill: View {
    let text: String
    let color: Color
    var pulsing = false
    @State private var on = false

    var body: some View {
        HStack(spacing: 5) {
            Circle().fill(color).frame(width: 6, height: 6)
                .opacity(pulsing && on ? 0.35 : 1)
                .animation(pulsing ? .easeInOut(duration: 0.8).repeatForever() : .default, value: on)
            Text(text).font(.system(size: 9.5, weight: .bold)).tracking(0.5).foregroundStyle(color)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(color.opacity(0.1), in: Capsule())
        .overlay(Capsule().stroke(color.opacity(0.25), lineWidth: 0.5))
        .onAppear { on = true }
    }
}

extension View {
    /// Standard scrolling screen container.
    func screenBackground(_ palette: Palette) -> some View {
        self.scrollContentBackground(.hidden)
            .background(palette.background.ignoresSafeArea())
            .scrollDismissesKeyboard(.interactively)
    }
}
