import SwiftUI
import Charts

enum ChartRange: String, CaseIterable, Identifiable {
    case m1 = "1M"
    case m5 = "5M"
    case m15 = "15M"
    case h1 = "1H"
    case all = "ALL"

    var id: String { rawValue }

    var seconds: TimeInterval? {
        switch self {
        case .m1: return 60
        case .m5: return 300
        case .m15: return 900
        case .h1: return 3_600
        case .all: return nil
        }
    }
}

struct TradeMarker: Identifiable {
    let id: UUID
    let date: Date
    let price: Double
    let isBuy: Bool
}

/// Price line + area with volume bars and buy/sell markers.
struct PriceChart: View {
    let points: [PricePoint]
    var markers: [TradeMarker] = []
    @Binding var range: ChartRange
    var height: CGFloat = 220
    var showsVolume = true
    @State private var selected: PricePoint?

    private var visible: [PricePoint] {
        guard let last = points.last, let seconds = range.seconds else { return Self.thin(points, max: 400) }
        let cutoff = last.timestamp.addingTimeInterval(-seconds)
        return Self.thin(points.filter { $0.timestamp >= cutoff }, max: 400)
    }

    private var isUp: Bool { (visible.last?.priceSOL ?? 0) >= (visible.first?.priceSOL ?? 0) }

    var body: some View {
        let data = visible
        let color = isUp ? Theme.green : Theme.red
        let prices = data.map(\.priceSOL)
        let low = prices.min() ?? 0
        let high = prices.max() ?? 1
        let pad = max((high - low) * 0.08, high * 0.001)
        let start = data.first?.timestamp ?? Date()
        let visibleMarkers = markers.filter { $0.date >= start }

        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                if let point = selected ?? data.last {
                    Text(Fmt.price(point.priceSOL)).font(.num(18, .bold)).foregroundStyle(Theme.textPrimary)
                    Text("SOL").font(.system(size: 11, weight: .medium)).foregroundStyle(Theme.textSecondary)
                    if let first = data.first, first.priceSOL > 0 {
                        PNLBadge(percent: (point.priceSOL / first.priceSOL - 1) * 100, size: 10)
                    }
                    Spacer()
                    Text(point.timestamp, format: .dateTime.hour().minute().second())
                        .font(.num(10, .medium)).foregroundStyle(Theme.textTertiary)
                }
            }
            .frame(height: 22)

            if data.count < 2 {
                EmptyStateView(icon: "chart.xyaxis.line", title: "Collecting price history…",
                               message: "Points appear as new prices arrive.")
                    .frame(height: height)
            } else {
                Chart {
                    ForEach(data) { p in
                        AreaMark(x: .value("Time", p.timestamp), yStart: .value("Low", low - pad), yEnd: .value("Price", p.priceSOL))
                            .foregroundStyle(LinearGradient(colors: [color.opacity(0.22), color.opacity(0)], startPoint: .top, endPoint: .bottom))
                            .interpolationMethod(.linear)
                        LineMark(x: .value("Time", p.timestamp), y: .value("Price", p.priceSOL))
                            .foregroundStyle(color)
                            .lineStyle(StrokeStyle(lineWidth: 1.6))
                            .interpolationMethod(.linear)
                    }
                    ForEach(visibleMarkers) { m in
                        PointMark(x: .value("Time", m.date), y: .value("Price", m.price))
                            .symbol(m.isBuy ? BasicChartSymbolShape.triangle : BasicChartSymbolShape.square)
                            .symbolSize(60)
                            .foregroundStyle(m.isBuy ? Theme.green : Theme.red)
                            .annotation(position: m.isBuy ? .bottom : .top, spacing: 2) {
                                Text(m.isBuy ? "B" : "S").font(.system(size: 8, weight: .heavy))
                                    .foregroundStyle(m.isBuy ? Theme.green : Theme.red)
                            }
                    }
                    if let selected {
                        RuleMark(x: .value("Time", selected.timestamp))
                            .foregroundStyle(Theme.textTertiary)
                            .lineStyle(StrokeStyle(lineWidth: 0.6, dash: [3, 3]))
                    }
                }
                .chartYScale(domain: (low - pad)...(high + pad))
                .chartXAxis {
                    AxisMarks(values: .automatic(desiredCount: 4)) { _ in
                        AxisGridLine(stroke: StrokeStyle(lineWidth: 0.3)).foregroundStyle(Theme.textTertiary.opacity(0.3))
                        AxisValueLabel(format: .dateTime.hour().minute()).font(.num(9, .regular)).foregroundStyle(Theme.textTertiary)
                    }
                }
                .chartYAxis {
                    AxisMarks(position: .trailing, values: .automatic(desiredCount: 4)) { value in
                        AxisGridLine(stroke: StrokeStyle(lineWidth: 0.3)).foregroundStyle(Theme.textTertiary.opacity(0.3))
                        AxisValueLabel {
                            if let v = value.as(Double.self) { Text(Fmt.price(v, significant: 3)).font(.num(9, .regular)).foregroundStyle(Theme.textTertiary) }
                        }
                    }
                }
                .chartOverlay { proxy in
                    GeometryReader { geo in
                        Rectangle().fill(.clear).contentShape(Rectangle())
                            .gesture(DragGesture(minimumDistance: 0)
                                .onChanged { drag in
                                    guard let frame = proxy.plotFrame else { return }
                                    let x = drag.location.x - geo[frame].origin.x
                                    if let date: Date = proxy.value(atX: x) {
                                        selected = data.min { abs($0.timestamp.timeIntervalSince(date)) < abs($1.timestamp.timeIntervalSince(date)) }
                                    }
                                }
                                .onEnded { _ in selected = nil })
                    }
                }
                .frame(height: height)

                if showsVolume {
                    Chart(data) { p in
                        BarMark(x: .value("Time", p.timestamp), y: .value("Volume", p.volumeUSD))
                            .foregroundStyle(Theme.textTertiary.opacity(0.6))
                    }
                    .chartXAxis(.hidden)
                    .chartYAxis {
                        AxisMarks(position: .trailing, values: .automatic(desiredCount: 2)) { value in
                            AxisValueLabel {
                                if let v = value.as(Double.self) { Text(Fmt.usdCompact(v)).font(.num(8, .regular)).foregroundStyle(Theme.textTertiary) }
                            }
                        }
                    }
                    .frame(height: 44)
                }
            }

            RangePicker(range: $range)
        }
    }

    /// Keeps at most `max` evenly spaced points so charts stay fast.
    static func thin(_ points: [PricePoint], max: Int) -> [PricePoint] {
        guard points.count > max else { return points }
        let step = Double(points.count - 1) / Double(max - 1)
        return (0..<max).map { points[Int((Double($0) * step).rounded())] }
    }
}

struct RangePicker: View {
    @Binding var range: ChartRange
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 4) {
            ForEach(ChartRange.allCases) { r in
                Button {
                    Haptics.selection()
                    withAnimation(.easeOut(duration: 0.2)) { range = r }
                } label: {
                    Text(r.rawValue)
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(range == r ? Theme.textPrimary : Theme.textTertiary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                        .background(range == r ? palette.border : .clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
    }
}

/// Portfolio equity curve.
struct EquityChart: View {
    let points: [EquityPoint]
    let baseline: Double
    var height: CGFloat = 140

    var body: some View {
        let last = points.last?.equitySOL ?? baseline
        let color = last >= baseline ? Theme.green : Theme.red
        let values = points.map(\.equitySOL) + [baseline]
        let low = values.min() ?? 0
        let high = values.max() ?? 1
        let pad = max((high - low) * 0.1, 0.01)

        if points.count < 2 {
            EmptyStateView(icon: "chart.line.uptrend.xyaxis", title: "No history yet").frame(height: height)
        } else {
            Chart {
                RuleMark(y: .value("Start", baseline))
                    .foregroundStyle(Theme.textTertiary.opacity(0.6))
                    .lineStyle(StrokeStyle(lineWidth: 0.6, dash: [3, 3]))
                ForEach(points) { p in
                    AreaMark(x: .value("Time", p.timestamp), yStart: .value("Low", low - pad), yEnd: .value("Equity", p.equitySOL))
                        .foregroundStyle(LinearGradient(colors: [color.opacity(0.2), color.opacity(0)], startPoint: .top, endPoint: .bottom))
                    LineMark(x: .value("Time", p.timestamp), y: .value("Equity", p.equitySOL))
                        .foregroundStyle(color)
                        .lineStyle(StrokeStyle(lineWidth: 1.6))
                }
            }
            .chartYScale(domain: (low - pad)...(high + pad))
            .chartXAxis(.hidden)
            .chartYAxis {
                AxisMarks(position: .trailing, values: .automatic(desiredCount: 3)) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.3)).foregroundStyle(Theme.textTertiary.opacity(0.3))
                    AxisValueLabel {
                        if let v = value.as(Double.self) { Text(Fmt.sol(v, decimals: 2)).font(.num(9, .regular)).foregroundStyle(Theme.textTertiary) }
                    }
                }
            }
            .frame(height: height)
        }
    }
}
