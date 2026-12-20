import Foundation
import Observation

/// Persists `AppSettings` as JSON in UserDefaults. Writes happen on every change.
@MainActor
@Observable
final class SettingsStore {
    private static let key = "memesniper.settings.v1"
    private let defaults: UserDefaults

    private(set) var settings: AppSettings

    /// Applies and persists new settings.
    func update(_ newValue: AppSettings) {
        guard newValue != settings else { return }
        settings = newValue
        save()
        Haptics.isEnabled = newValue.appearance.haptics
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        if let data = defaults.data(forKey: Self.key), let decoded = try? JSONDecoder().decode(AppSettings.self, from: data) {
            settings = decoded
        } else {
            settings = .default
        }
        Haptics.isEnabled = settings.appearance.haptics
    }

    private func save() {
        if let data = try? JSONEncoder().encode(settings) { defaults.set(data, forKey: Self.key) }
    }

    func resetToDefaults() { update(.default) }
}
