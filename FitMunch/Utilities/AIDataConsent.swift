import Foundation

/// One AI-data choice per FitMunch account. Coach, receipt scan, and meal plans share it.
@MainActor
final class AIDataConsent: ObservableObject {
    static let shared = AIDataConsent()
    static let currentVersion = 2

    /// Bumps when the stored choice changes so Me and the three features refresh.
    @Published private(set) var revision = 0
    @Published private(set) var disclosure = AIConsentDisclosure.fallback

    private init() {}

    func allows(_ userId: String?) -> Bool {
        choice(for: userId) == "allow" && storedVersion(for: userId) >= Self.currentVersion
    }

    func isDenied(_ userId: String?) -> Bool {
        choice(for: userId) == "deny"
    }

    func needsPrompt(_ userId: String?) -> Bool {
        guard let choice = choice(for: userId) else { return true }
        if choice == "deny" { return false }
        return storedVersion(for: userId) < Self.currentVersion
    }

    @discardableResult
    func allow(userId: String?) async -> Bool {
        let saved = await syncChoice(allowed: true, userId: userId)
        if saved {
            set("allow", userId: userId, version: Self.currentVersion, sync: false)
        }
        return saved
    }

    func deny(userId: String?) {
        set("deny", userId: userId, version: Self.currentVersion, sync: true)
    }

    /// Server value wins when the account has already answered. Unknown does not wipe a local choice.
    func applyServer(_ value: Bool?, version: Int?, userId: String) {
        guard let value else { return }
        let stored = version ?? (value ? 1 : Self.currentVersion)
        set(value ? "allow" : "deny", userId: userId, version: stored, sync: false)
    }

    /// Screenshot and review launches are already allowed so camera and plan checks stay reachable.
    func grantLaunch(userId: String) {
        set("allow", userId: userId, version: Self.currentVersion, sync: false)
    }

    func loadDisclosure() async {
        if let remote = try? await APIClient.request("/ai/consent-disclosure", authed: false, as: AIConsentDisclosureResponse.self),
           remote.success != false,
           let paragraphs = remote.paragraphs,
           !paragraphs.isEmpty,
           Self.namesProviders(paragraphs) {
            disclosure = AIConsentDisclosure(
                version: remote.version ?? Self.currentVersion,
                paragraphs: paragraphs,
                privacyUrl: remote.privacyUrl ?? AIConsentDisclosure.fallback.privacyUrl
            )
        }
    }

    private func syncChoice(allowed: Bool, userId: String?) async -> Bool {
        guard let userId, !userId.isEmpty else { return false }
        let body: [String: Any] = ["allowed": allowed, "version": Self.currentVersion]
        if await postChoice(body: body, allowed: allowed) { return true }
        guard choice(for: userId) == (allowed ? "allow" : "deny") || choice(for: userId) == nil else { return false }
        return await postChoice(body: body, allowed: allowed)
    }

    private func postChoice(body: [String: Any], allowed: Bool) async -> Bool {
        let saved = try? await APIClient.request("/auth/ai-consent", method: "POST", body: body, as: AIConsentSaveResponse.self)
        return saved?.success == true
            && saved?.aiDataConsent == allowed
            && (saved?.aiDataConsentVersion ?? saved?.version) == Self.currentVersion
    }

    private static func namesProviders(_ paragraphs: [String]) -> Bool {
        let text = paragraphs.joined(separator: " ")
        return ["OpenRouter", "xAI", "OpenAI", "Anthropic"].allSatisfy { text.contains($0) }
    }

    private func choice(for userId: String?) -> String? {
        guard let userId, !userId.isEmpty else { return nil }
        let stored = UserDefaults.standard.string(forKey: storageKey(userId))
        if stored == "allow" || stored == "deny" { return stored }
        return nil
    }

    private func storedVersion(for userId: String?) -> Int {
        guard let userId, !userId.isEmpty else { return 0 }
        let key = versionKey(userId)
        if UserDefaults.standard.object(forKey: key) == nil {
            return choice(for: userId) == nil ? 0 : 1
        }
        return UserDefaults.standard.integer(forKey: key)
    }

    private func set(_ value: String, userId: String?, version: Int, sync: Bool) {
        guard let userId, !userId.isEmpty else { return }
        UserDefaults.standard.set(value, forKey: storageKey(userId))
        UserDefaults.standard.set(version, forKey: versionKey(userId))
        revision += 1
        guard sync else { return }
        Task {
            await syncChoice(allowed: value == "allow", userId: userId)
        }
    }

    private func storageKey(_ userId: String) -> String {
        "aiDataConsent.\(userId)"
    }

    private func versionKey(_ userId: String) -> String {
        "aiDataConsentVersion.\(userId)"
    }
}

struct AIConsentDisclosure: Equatable {
    var version: Int
    var paragraphs: [String]
    var privacyUrl: String

    static let fallback = AIConsentDisclosure(
        version: 2,
        paragraphs: [
            "Coach, Scan, and Plan use this one choice. It is stored on your account.",
            "Coach sends up to 16 recent messages, including the coach's replies. Age, sex, weight, height, goal, activity, diet, allergies, daily targets, logged meals, logging streak, training, active diet and allergy filters, and the saved meal plan are added from your account. They are not typed into the chat. FitMunch may send this through OpenRouter (United States) to a model host with zero data retention, most likely in the United States. Otherwise, or if that fails, it tries xAI, then OpenAI, then Anthropic, all in the United States.",
            "Receipt photos: FitMunch may send a receipt photo through OpenRouter to a model host, or to xAI or OpenAI as fallbacks. It is processed most likely in the United States or in other countries outside China. FitMunch asks OpenRouter to skip providers based in China. It never goes to Anthropic.",
            "A meal plan sends the goal as a label, calories, protein, the number of days, dietary requirements, and allergies. It uses that same provider order.",
            "Not now leaves Coach, Scan, Plan, insights, and the weekly review off. The rest of FitMunch keeps working. You can change this later in Me, Privacy.",
        ],
        privacyUrl: "https://www.fitmunch.com.au/privacy"
    )
}

struct AIConsentDisclosureResponse: Decodable {
    let success: Bool?
    let version: Int?
    let paragraphs: [String]?
    let privacyUrl: String?
}

struct AIConsentSaveResponse: Decodable {
    let success: Bool?
    let aiDataConsent: Bool?
    let aiDataConsentVersion: Int?
    let version: Int?
    let error: String?
}
