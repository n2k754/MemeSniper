import SwiftUI

/// Final review of a real-money order. Nothing is signed until the user confirms (then Face ID).
struct LiveTradeConfirmSheet: View {
    let preview: LiveOrderPreview
    let reason: TradeReason
    @Environment(AppState.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var executing = false
    @State private var completed: Trade?
    @State private var failure: String?

    var body: some View {
        let palette = Palette.of(app.settings.appearance.theme)
        let isBuy = preview.side == .buy
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    VStack(spacing: 6) {
                        Image(systemName: "bolt.shield.fill").font(.system(size: 30)).foregroundStyle(Theme.red)
                        Text(isBuy ? "Buy \(preview.token.symbol)" : "Sell \(preview.token.symbol)")
                            .font(.system(size: 20, weight: .heavy)).foregroundStyle(Theme.textPrimary)
                        Text("REAL ON-CHAIN TRANSACTION").font(.system(size: 10, weight: .heavy)).tracking(1).foregroundStyle(Theme.red)
                    }
                    .padding(.top, 8)

                    VStack(spacing: 0) {
                        StatRow(label: "You pay", value: isBuy ? "\(Fmt.sol(preview.inputAmount, decimals: 4)) SOL"
                                                              : "\(Fmt.compact(preview.inputAmount)) \(preview.token.symbol)")
                        StatRow(label: "You receive (est.)", value: isBuy ? "\(Fmt.compact(preview.outputAmount)) \(preview.token.symbol)"
                                                                         : "\(Fmt.sol(preview.outputAmount, decimals: 4)) SOL")
                        StatRow(label: "Minimum received", value: isBuy ? "\(Fmt.compact(preview.minimumOutput)) \(preview.token.symbol)"
                                                                       : "\(Fmt.sol(preview.minimumOutput, decimals: 4)) SOL")
                        StatRow(label: "Price impact", value: String(format: "%.2f%%", preview.quote.priceImpactPercent),
                                valueColor: preview.quote.priceImpactPercent > 2 ? Theme.amber : Theme.textPrimary)
                        StatRow(label: "Slippage tolerance", value: String(format: "%.2f%%", Double(preview.quote.slippageBps) / 100))
                        StatRow(label: "Max priority fee", value: "\(Fmt.sol(Lamports.toSOL(app.settings.live.maxPriorityFeeLamports), decimals: 4)) SOL")
                        StatRow(label: "Wallet", value: app.wallet.address.map(Fmt.shortAddress) ?? "—", mono: true)
                        StatRow(label: "Mint", value: Fmt.shortAddress(preview.token.address), mono: true)
                    }
                    .card()

                    Text("The swap route comes from Jupiter and is signed on this device. Memecoins can go to zero in seconds; the transaction cannot be reversed once sent.")
                        .font(.system(size: 11)).foregroundStyle(Theme.textSecondary).multilineTextAlignment(.center)

                    if let status = app.live.statusMessage, executing {
                        HStack(spacing: 8) {
                            ProgressView()
                            Text(status).font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.textSecondary)
                        }
                    }

                    if let trade = completed {
                        VStack(spacing: 6) {
                            Label("Confirmed on-chain", systemImage: "checkmark.seal.fill").font(.system(size: 14, weight: .bold)).foregroundStyle(Theme.green)
                            if let sig = trade.txSignature, let url = URL(string: "https://solscan.io/tx/\(sig)") {
                                Link("View transaction on Solscan", destination: url).font(.system(size: 12, weight: .semibold))
                            }
                        }
                        .card()
                        Button("Done") { dismiss() }.buttonStyle(ActionButtonStyle())
                    } else {
                        if let failure {
                            Text(failure).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.red)
                                .frame(maxWidth: .infinity, alignment: .leading).card()
                        }
                        Button {
                            confirm()
                        } label: {
                            Text(isBuy ? "CONFIRM BUY WITH FACE ID" : "CONFIRM SELL WITH FACE ID")
                        }
                        .buttonStyle(ActionButtonStyle(color: Theme.red, foreground: .white))
                        .disabled(executing)
                        Button("Cancel") { dismiss() }
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(Theme.textSecondary)
                            .disabled(executing)
                    }
                }
                .padding(16)
            }
            .background(palette.background.ignoresSafeArea())
            .navigationBarTitleDisplayMode(.inline)
        }
        .interactiveDismissDisabled(executing)
        .presentationDetents([.large])
    }

    private func confirm() {
        executing = true
        failure = nil
        Haptics.heavy()
        Task {
            do {
                completed = try await app.live.execute(preview, reason: reason)
                Haptics.success()
            } catch {
                failure = error.localizedDescription
                Haptics.error()
            }
            executing = false
        }
    }
}
