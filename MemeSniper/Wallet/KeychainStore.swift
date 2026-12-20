import Foundation
import Security
import LocalAuthentication

enum KeychainError: LocalizedError {
    case accessControl
    case status(OSStatus)
    case notFound
    case cancelled

    var errorDescription: String? {
        switch self {
        case .accessControl: return "Could not create Keychain access control. A device passcode is required."
        case let .status(s):
            let message = SecCopyErrorMessageString(s, nil) as String? ?? "unknown"
            return "Keychain error \(s): \(message)"
        case .notFound: return "No wallet key stored on this device."
        case .cancelled: return "Authentication cancelled."
        }
    }
}

/// Stores the wallet secret key in the iOS Keychain:
/// - only on this device (never synced to iCloud or included in backups),
/// - readable only after Face ID / Touch ID / passcode (`.userPresence`).
enum KeychainStore {
    static let service = "com.memesniper.wallet.secret"
    static let account = "primary"

    static func saveSecret(_ secret: [UInt8]) throws {
        try? deleteSecret()
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .userPresence, &error) else {
            throw KeychainError.accessControl
        }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessControl as String: access,
            kSecValueData as String: Data(secret),
        ]
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else { throw KeychainError.status(status) }
    }

    /// Prompts for Face ID / passcode. Blocking: call off the main thread.
    static func loadSecret(reason: String) throws -> [UInt8] {
        let context = LAContext()
        context.localizedReason = reason
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
            kSecUseAuthenticationContext as String: context,
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        switch status {
        case errSecSuccess:
            guard let data = result as? Data else { throw KeychainError.notFound }
            return [UInt8](data)
        case errSecItemNotFound: throw KeychainError.notFound
        case errSecUserCanceled, errSecAuthFailed: throw KeychainError.cancelled
        default: throw KeychainError.status(status)
        }
    }

    static func deleteSecret() throws {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw KeychainError.status(status) }
    }
}
