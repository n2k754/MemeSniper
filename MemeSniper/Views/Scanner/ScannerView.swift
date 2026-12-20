import SwiftUI

struct ScannerView: View {
    @Environment(AppState.self) private var app
    @Environment(\.palette) private var palette
    @State private var sort: TokenSort?
    @State private var search = ""
    @State private var applyFilters = true
    @State private var searchResults: [Token]?
    @State private var searching = false
    @FocusState private var searchFocused: Bool

    private var effectiveSort: TokenSort { sort ?? app.settings.scanner.defaultSort }

    var body: some View {
        let now = Date()
        let tokens = visibleTokens(now: now)
        let held = Set(app.portfolio.state.openPositions.map(\.token.address))

        ScrollView {
            LazyVStack(spacing: 8, pinnedViews: [.sectionHeaders]) {
                Section {
                    if let error = app.market.lastError {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .font(.system(size: 11)).foregroundStyle(Theme.amber)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .card(padding: 10)
                    }
                    if tokens.isEmpty {
                        EmptyStateView(icon: "magnifyingglass",
                                       title: app.market.isLoading ? "Loading…" : "No tokens match",
                                       message: applyFilters ? "Scanner filters from Settings are applied. Tap FILTERS to show everything." : nil)
                    }
                    ForEach(tokens) { token in
                        NavigationLink(value: TokenRoute(address: token.address)) {
                            TokenRow(token: token, now: now, held: held.contains(token.address))
                        }
                        .buttonStyle(.plain)
                        .simultaneousGesture(TapGesture().onEnded {
                            Haptics.tap()
                            app.market.track(token)
                        })
                    }
                } header: {
                    controls.background(palette.background)
                }
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 16)
            .animation(.easeOut(duration: 0.2), value: tokens.map(\.address))
        }
        .screenBackground(palette)
        .toolbar(.hidden, for: .navigationBar)
        .refreshable { await app.market.refreshLive() }
    }

    private func visibleTokens(now: Date) -> [Token] {
        var list = searchResults ?? app.market.tokens.matching(search: search)
        if applyFilters && searchResults == nil { list = list.filter { app.settings.scanner.passes($0, now: now) } }
        return effectiveSort.sorted(list)
    }

    private var controls: some View {
        VStack(spacing: 10) {
            ScreenHeader(title: "SCANNER", subtitle: subtitle) {
                Menu {
                    Picker("Data source", selection: Binding(get: { app.settings.dataSource }, set: { newValue in
                        app.settings.dataSource = newValue
                        app.market.setSource(newValue)
                        searchResults = nil
                    })) {
                        ForEach(MarketDataSource.allCases) { Text($0.title).tag($0) }
                    }
                } label: {
                    DataSourceTag(source: app.market.source)
                }
            }
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").font(.system(size: 13)).foregroundStyle(Theme.textTertiary)
                TextField("", text: $search, prompt: Text(app.market.source.isLive ? "Search name, ticker or mint (DexScreener)" : "Search name, ticker or address")
                    .foregroundColor(Theme.textTertiary))
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.textPrimary)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.search)
                    .focused($searchFocused)
                    .onSubmit { runSearch() }
                    .onChange(of: search) { _, newValue in if newValue.isEmpty { searchResults = nil } }
                if searching { ProgressView().controlSize(.small) }
                if !search.isEmpty {
                    Button { search = ""; searchResults = nil } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.textTertiary)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(palette.card, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(searchFocused ? Theme.green.opacity(0.5) : palette.border, lineWidth: 0.5))

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    Chip(title: "FILTERS", selected: applyFilters) { applyFilters.toggle() }
                    ForEach(TokenSort.allCases) { option in
                        Chip(title: option.title, selected: effectiveSort == option) { sort = option }
                    }
                }
            }
        }
        .padding(.bottom, 4)
    }

    private var subtitle: String {
        let count = app.market.tokens.count
        let updated = app.market.lastUpdate.map { "updated \($0.formatted(date: .omitted, time: .standard))" } ?? "waiting for data"
        return "\(count) tokens · \(updated)"
    }

    private func runSearch() {
        let q = search.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { searchResults = nil; return }
        guard app.market.source.isLive else { searchResults = nil; return }   // simulated search filters locally as you type
        searching = true
        Task {
            let results = await app.market.search(q)
            searchResults = results
            searching = false
        }
    }
}
