import SwiftUI

enum AppTab: String, CaseIterable, Identifiable {
    case home, scanner, sniper, positions, settings

    var id: String { rawValue }

    var title: String {
        switch self {
        case .home: return "HOME"
        case .scanner: return "SCANNER"
        case .sniper: return "SNIPER"
        case .positions: return "POSITIONS"
        case .settings: return "SETTINGS"
        }
    }

    var icon: String {
        switch self {
        case .home: return "square.grid.2x2.fill"
        case .scanner: return "dot.radiowaves.up.forward"
        case .sniper: return "scope"
        case .positions: return "briefcase.fill"
        case .settings: return "slider.horizontal.3"
        }
    }
}

/// Custom bottom bar. The sniper tab pulses green while the bot runs.
struct BottomNavigation: View {
    @Binding var selection: AppTab
    var botRunning: Bool
    var openPositions: Int
    @Environment(\.palette) private var palette
    @Namespace private var indicator

    var body: some View {
        HStack(spacing: 0) {
            ForEach(AppTab.allCases) { tab in
                Button {
                    guard selection != tab else { return }
                    Haptics.selection()
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.85)) { selection = tab }
                } label: {
                    VStack(spacing: 4) {
                        ZStack(alignment: .topTrailing) {
                            Image(systemName: tab.icon)
                                .font(.system(size: 17, weight: .semibold))
                                .symbolEffect(.pulse, options: .repeating, isActive: tab == .sniper && botRunning)
                            if tab == .positions && openPositions > 0 {
                                Text("\(openPositions)")
                                    .font(.system(size: 8, weight: .heavy))
                                    .foregroundStyle(.black)
                                    .padding(.horizontal, 4)
                                    .padding(.vertical, 1)
                                    .background(Theme.green, in: Capsule())
                                    .offset(x: 9, y: -5)
                            }
                        }
                        .frame(height: 22)
                        Text(tab.title).font(.system(size: 8.5, weight: .bold)).tracking(0.4)
                    }
                    .foregroundStyle(color(for: tab))
                    .frame(maxWidth: .infinity)
                    .padding(.top, 9)
                    .padding(.bottom, 6)
                    .overlay(alignment: .top) {
                        if selection == tab {
                            Capsule().fill(Theme.green).frame(width: 22, height: 2)
                                .matchedGeometryEffect(id: "indicator", in: indicator)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tab.title.capitalized)
            }
        }
        .padding(.horizontal, 6)
        .background(palette.backgroundSecondary.opacity(0.97).ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { Rectangle().fill(palette.border).frame(height: 0.5) }
    }

    private func color(for tab: AppTab) -> Color {
        if tab == .sniper && botRunning { return Theme.green }
        return selection == tab ? Theme.textPrimary : Theme.textTertiary
    }
}
