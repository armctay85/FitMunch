import Foundation
import RevenueCat
import SwiftUI

/// Owns the FitMunch account session — the same accounts as fitmunch.com.au.
@MainActor
final class AuthManager: ObservableObject {
    static let shared = AuthManager()

    @Published var user: APIUser?
    @Published var isAuthenticated = false
    @Published var isRestoring = true
    @Published var isLoading = false
    @Published var errorMessage: String?

    /// Premium from EITHER rail: web Stripe tier (server) or Apple IAP (RevenueCat).
    var isPremiumTier: Bool {
        (user?.subscriptionTier ?? "free") != "free"
    }

    private init() {
        if AuditLaunch.isAuthError {
            isAuthenticated = false
            isRestoring = false
            errorMessage = "Invalid email or password."
            return
        }
        #if DEBUG
        if ScreenshotLaunch.PersonaGate.isPermitted {
            ScreenshotLaunch.prepareSession()
            user = APIUser(
                id: "screenshot-user",
                name: ScreenshotLaunch.PersonaGate.name,
                email: ScreenshotLaunch.PersonaGate.email,
                subscriptionTier: "premium",
                role: "client"
            )
            isAuthenticated = true
            isRestoring = false
        } else if Build13ProofLaunch.isActive {
            Build13ProofLaunch.prepareSession()
            user = APIUser(
                id: Build13ProofLaunch.userId,
                name: Build13ProofLaunch.personaName,
                email: Build13ProofLaunch.personaEmail,
                subscriptionTier: "premium",
                role: "client"
            )
            isAuthenticated = true
            isRestoring = false
        } else if ReviewLaunch.isActive {
            ReviewLaunch.prepareSession()
            user = APIUser(
                id: "review-user",
                name: ReviewLaunch.personaName,
                email: ReviewLaunch.personaEmail,
                subscriptionTier: "free",
                role: "client"
            )
            isAuthenticated = true
            isRestoring = false
        } else if AuditLaunch.isOnboarding || AuditLaunch.isConsentPrompt {
            // The flow recording signs in as the QA account before Me. Leave
            // the Reviewer seed unset so that email is never on screen.
            if !AuditLaunch.isFlowQA {
                user = APIUser(
                    id: "review-user",
                    name: ReviewLaunch.personaName,
                    email: ReviewLaunch.personaEmail,
                    subscriptionTier: "free",
                    role: "client"
                )
            }
            isAuthenticated = true
            isRestoring = false
            UserDefaults.standard.set(true, forKey: "notificationsEnabled")
            if AuditLaunch.isOnboarding {
                UserDefaults.standard.set(false, forKey: Constants.UserDefaultsKeys.hasCompletedOnboarding)
            } else {
                UserDefaults.standard.set(true, forKey: Constants.UserDefaultsKeys.hasCompletedOnboarding)
                UserDefaults.standard.removeObject(forKey: "aiDataConsent.review-user")
            }
        }
        #endif
    }

    /// Restore the session on launch.
    func bootstrap() async {
        if AuditLaunch.isAuthError {
            KeychainStore.token = nil
            isAuthenticated = false
            isRestoring = false
            if errorMessage == nil {
                errorMessage = "Invalid email or password."
            }
            return
        }
        if ScreenshotLaunch.isActive || Build13ProofLaunch.isActive || ReviewLaunch.isActive || AuditLaunch.isOnboarding || AuditLaunch.isConsentPrompt {
            isRestoring = false
            if AuditLaunch.isFlowQA && user == nil && !isAuthenticated {
                return
            }
            isAuthenticated = true
            return
        }
        defer { isRestoring = false }
        guard KeychainStore.token != nil else { return }
        do {
            let me = try await APIClient.request("/auth/me", as: MeResponse.self)
            if me.success, let user = me.user {
                self.user = user
                self.isAuthenticated = true
                AIDataConsent.shared.applyServer(user.aiDataConsent, version: user.aiDataConsentVersion, userId: user.id)
                identifyRevenueCat(userId: user.id)
            } else {
                KeychainStore.token = nil
            }
        } catch APIError.unauthorised {
            KeychainStore.token = nil
        } catch {
            // Offline etc. — keep the token, allow the app to open; API calls will surface errors.
            if KeychainStore.token != nil { self.isAuthenticated = true }
        }
    }

    func login(email: String, password: String) async -> Bool {
        await authenticate(path: "/auth/login", body: ["email": email, "password": password])
    }

    func register(name: String, email: String, password: String) async -> Bool {
        await authenticate(path: "/auth/register", body: ["name": name, "email": email, "password": password,
                                                          "attribution": ["utm_source": "ios_app", "landing": "ios"]])
    }

    private func authenticate(path: String, body: [String: Any]) async -> Bool {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            let res = try await APIClient.request(path, method: "POST", body: body, authed: false, as: AuthResponse.self)
            guard res.success, let token = res.token, let user = res.user else {
                errorMessage = res.error ?? "Something went wrong. Please try again."
                return false
            }
            KeychainStore.token = token
            if path == "/auth/login" {
                UserDefaults.standard.set(true, forKey: Constants.UserDefaultsKeys.hasCompletedOnboarding)
            }
            self.user = user
            self.isAuthenticated = true
            AIDataConsent.shared.applyServer(user.aiDataConsent, version: user.aiDataConsentVersion, userId: user.id)
            identifyRevenueCat(userId: user.id)
            return true
        } catch {
            errorMessage = (error as? APIError)?.errorDescription ?? error.localizedDescription
            return false
        }
    }

    /// Re-fetch the profile (e.g. after purchase/sync so the tier updates).
    func refreshMe() async {
        guard KeychainStore.token != nil else { return }
        if let me = try? await APIClient.request("/auth/me", as: MeResponse.self), me.success {
            self.user = me.user
            if let user = me.user {
                AIDataConsent.shared.applyServer(user.aiDataConsent, version: user.aiDataConsentVersion, userId: user.id)
            }
        }
    }

    func logout() {
        KeychainStore.token = nil
        user = nil
        isAuthenticated = false
        if Constants.isRevenueCatConfigured, Purchases.isConfigured {
            Task { _ = try? await Purchases.shared.logOut() }
        }
    }

    /// Clears on-device logs and per-user defaults after the server deletes the account.
    func wipeLocalAccountData() {
        let defaults = UserDefaults.standard
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix("aiDataConsent.") || key.hasPrefix("aiDataConsentVersion.") {
            defaults.removeObject(forKey: key)
        }
        defaults.removeObject(forKey: "completedWorkoutDays")
        defaults.removeObject(forKey: Constants.UserDefaultsKeys.dailyCalorieGoal)
        defaults.removeObject(forKey: Constants.UserDefaultsKeys.dailyProteinGoal)
        defaults.removeObject(forKey: Constants.UserDefaultsKeys.dailyCarbGoal)
        defaults.removeObject(forKey: Constants.UserDefaultsKeys.dailyFatGoal)
        if let userId = user?.id {
            SavedWeekStore.clear(userId: userId)
        }
        SavedWeekStore.clear(userId: nil)
        NotificationCenter.default.post(name: Notification.Name("fitmunch.wipeLocalAccountData"), object: nil)
    }

    /// Permanent server-side deletion (App Store requirement).
    func deleteAccount() async -> Bool {
        isLoading = true
        defer { isLoading = false }
        do {
            let res = try await APIClient.request("/auth/account", method: "DELETE", as: GenericResponse.self)
            if res.success == true {
                wipeLocalAccountData()
                logout()
                return true
            }
            errorMessage = res.error ?? "Could not delete account."
            return false
        } catch {
            errorMessage = (error as? APIError)?.errorDescription ?? error.localizedDescription
            return false
        }
    }

    /// Ties Apple IAP purchases to the FitMunch account so the RevenueCat
    /// webhook can set the same subscription tier the website uses.
    private func identifyRevenueCat(userId: String) {
        guard Constants.isRevenueCatConfigured, Purchases.isConfigured else { return }
        Task { _ = try? await Purchases.shared.logIn(userId) }
    }
}
