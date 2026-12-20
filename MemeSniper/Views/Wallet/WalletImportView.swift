import SwiftUI

/// Two-step import: paste a key or phrase → check the derived address → store it in the Keychain.
struct WalletImportView: View {
    @Environment(AppState.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var secret = ""
    @State private var passphrase = ""
    @State private var account = 0
    @State private var reveal = false
    @State private var preview: SolanaKeypair?
    @State private var errorMessage: String?

    private var looksLikePhrase: Bool { Mnemonic.words(in: secret).count > 1 && !secret.trimmingCharacters(in: .whitespaces).hasPrefix("[") }

    var body: some View {
        let palette = Palette.of(app.settings.appearance.theme)
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text("Paste a base58 private key, a Solana CLI JSON key ([12, 34, …]) or a BIP-39 recovery phrase.")
                        .font(.system(size: 12)).foregroundStyle(Theme.textSecondary)

                    ZStack(alignment: .topLeading) {
                        if reveal {
                            TextEditor(text: $secret)
                                .scrollContentBackground(.hidden)
                                .font(.mono(12))
                                .frame(minHeight: 110)
                        } else {
                            SecureField("Private key or recovery phrase", text: $secret)
                                .font(.mono(12))
                                .padding(.vertical, 8)
                        }
                    }
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(10)
                    .background(palette.card, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.border, lineWidth: 0.5))
                    .onChange(of: secret) { _, _ in preview = nil; errorMessage = nil }

                    Toggle("Show text", isOn: $reveal).font(.system(size: 12)).tint(Theme.green)

                    if looksLikePhrase {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("RECOVERY PHRASE OPTIONS").microLabel()
                            SecureField("Optional BIP-39 passphrase", text: $passphrase)
                                .font(.system(size: 12))
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                            Stepper("Account index: \(account)  (m/44'/501'/\(account)'/0')", value: $account, in: 0...20)
                                .font(.system(size: 12))
                            Text("Index 0 is the first account in Phantom, Solflare and Backpack.")
                                .font(.system(size: 10)).foregroundStyle(Theme.textTertiary)
                        }
                        .card()
                        .onChange(of: account) { _, _ in preview = nil }
                        .onChange(of: passphrase) { _, _ in preview = nil }
                    }

                    if let errorMessage {
                        Label(errorMessage, systemImage: "xmark.octagon.fill").font(.system(size: 12)).foregroundStyle(Theme.red)
                    }

                    if let preview {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("DERIVED ADDRESS — CHECK IT MATCHES YOUR WALLET").microLabel()
                            Text(preview.address).font(.mono(12, .semibold)).foregroundStyle(Theme.green).textSelection(.enabled)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .card()
                        Button("SAVE TO KEYCHAIN") { save(preview) }
                            .buttonStyle(ActionButtonStyle())
                    } else {
                        Button("CHECK KEY") { check() }
                            .buttonStyle(ActionButtonStyle(color: palette.border, foreground: Theme.textPrimary))
                            .disabled(secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }

                    VStack(alignment: .leading, spacing: 4) {
                        Label("Stored only on this iPhone (Keychain, this-device-only, Face ID / passcode).", systemImage: "lock.fill")
                        Label("Never synced, never sent to any server. Signing happens on device.", systemImage: "iphone")
                        Label("Use a dedicated wallet with small funds.", systemImage: "exclamationmark.triangle")
                    }
                    .font(.system(size: 11)).foregroundStyle(Theme.textSecondary)
                }
                .padding(16)
            }
            .background(palette.background.ignoresSafeArea())
            .navigationTitle("Import wallet")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Cancel") { clear(); dismiss() } } }
        }
        .interactiveDismissDisabled(!secret.isEmpty)
    }

    private func check() {
        do {
            preview = try app.wallet.preview(input: secret, passphrase: passphrase, account: UInt32(account))
            errorMessage = nil
            Haptics.success()
        } catch {
            preview = nil
            errorMessage = error.localizedDescription
            Haptics.error()
        }
    }

    private func save(_ keypair: SolanaKeypair) {
        do {
            try app.wallet.save(keypair)
            clear()
            Haptics.success()
            app.notifications.post(.info, title: "Wallet imported", message: Fmt.shortAddress(keypair.address))
            dismiss()
            Task { if let rpc = try? app.live.rpc() { await app.wallet.refreshBalances(rpc: rpc) } }
        } catch {
            errorMessage = error.localizedDescription
            Haptics.error()
        }
    }

    /// Drops the pasted secret from view state.
    private func clear() {
        secret = ""
        passphrase = ""
        preview = nil
    }
}
