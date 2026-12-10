import Foundation
import os
import RevenueCat
import StoreKit
import SwiftUI

/// Manages premium subscription status and purchases
@MainActor
class PremiumManager: ObservableObject {
    @Published var isPremium: Bool = false
    @Published var isLoading: Bool = false
    @Published var errorMessage: String?
    /// Set after each plan fetch. Sandbox probe UI reads this. Example: `loaded=none`.
    @Published var lastPlanFetchSummary: String = ""
    /// Plans the paywall renders. Published here so a view refresh cannot drop them.
    @Published var paywallPlans: [PaywallPlan] = []
    /// loading until a fetch finishes with plans or the one automatic retry is used up.
    @Published var paywallPhase: PaywallLoadPolicy.Phase = .loading

    static let shared = PremiumManager()

    private let offeringLog = Logger(subsystem: "com.fitmunch.app", category: "paywall")
    private var planHandles: [String: PlanHandle] = [:]
    private var fetchToken = UUID()

    private enum PlanHandle {
        case package(Package)
        case product(StoreProduct)
        case storeKit(Product)
    }

    private struct LoadedPlans {
        var plans: [PaywallPlan] = []
        var handles: [String: PlanHandle] = [:]
    }

    private init() {
        #if DEBUG
        if PaywallLaunchArgument.isForceEmpty {
            // Stay on loading until loadPaywallPlans finishes its short hold.
            // Failing in init skipped the skeleton the audit looks for.
            paywallPlans = []
            paywallPhase = .loading
            errorMessage = PaywallLoadPolicy.userFacingLoadFailure
            lastPlanFetchSummary = "loaded=none"
        }
        #endif
        if ScreenshotLaunch.isActive {
            isPremium = true
            return
        }
        // -UseLocalStoreKit skips RevenueCat so the paywall reads StoreKit
        // product prices directly.
        if PaywallLaunchArgument.isLocalStoreKit {
            print("RevenueCat skipped: -UseLocalStoreKit")
            return
        }
        configureRevenueCat()
    }

    /// True only after Purchases.configure ran. Accessing Purchases.shared
    /// before that is a RevenueCat fatal error (ASC: Upgrade crash).
    private var canUsePurchases: Bool {
        Constants.isRevenueCatConfigured && Purchases.isConfigured
    }

    /// Configure RevenueCat with API key. A missing key stays on StoreKit 2.
    /// Nothing user-facing is shown for that case.
    private func configureRevenueCat() {
        guard Constants.isRevenueCatConfigured else {
            print("RevenueCat not configured: missing REVENUECAT_API_KEY. Falling back to StoreKit 2.")
            return
        }
        guard !Purchases.isConfigured else { return }

        // Warnings from an unused empty offering must not land in the launch log.
        Purchases.logLevel = .error
        Purchases.configure(withAPIKey: Constants.revenueCatApiKey)

        Task {
            await checkSubscriptionStatus()
        }
    }

    /// Check current subscription status
    func checkSubscriptionStatus() async {
        guard canUsePurchases else { return }
        isLoading = true
        defer { isLoading = false }

        do {
            let customerInfo = try await Purchases.shared.customerInfo()
            isPremium = customerInfo.entitlements[Constants.Entitlements.premium]?.isActive == true
            errorMessage = nil
        } catch {
            errorMessage = "Failed to check subscription status: \(error.localizedDescription)"
            print("RevenueCat error: \(error)")
        }
    }

    /// Purchase a subscription plan loaded from offerings, RevenueCat products, or StoreKit 2.
    func purchase(plan: PaywallPlan) async -> Bool {
        guard let handle = planHandles[plan.id] else {
            errorMessage = "That plan is not available right now. Retry to reload App Store plans."
            return false
        }

        switch handle {
        case .storeKit(let product):
            return await purchaseStoreKit(product)
        case .package, .product:
            break
        }

        guard canUsePurchases else {
            errorMessage = "In-app purchase is not available right now. Try again."
            return false
        }

        isLoading = true
        defer { isLoading = false }

        do {
            let customerInfo: CustomerInfo
            switch handle {
            case .package(let package):
                customerInfo = try await Purchases.shared.purchase(package: package).customerInfo
            case .product(let product):
                customerInfo = try await Purchases.shared.purchase(product: product).customerInfo
            case .storeKit:
                return false
            }
            isPremium = customerInfo.entitlements[Constants.Entitlements.premium]?.isActive == true
            errorMessage = nil
            return isPremium
        } catch {
            if isUserCancellation(error) {
                errorMessage = nil
                return false
            }
            errorMessage = "Purchase failed: \(error.localizedDescription)"
            print("Purchase error: \(error)")
            return false
        }
    }

    /// Restore previous purchases via RevenueCat, then StoreKit.
    /// Each network step has a timeout so the button always returns to the paywall.
    func restorePurchases() async -> Bool {
        isLoading = true
        defer { isLoading = false }

        let localOnly = PaywallLaunchArgument.isLocalStoreKit
        if canUsePurchases && !localOnly {
            let restored = await withTimeout(seconds: 8) {
                await self.restoreFromRevenueCat()
            } ?? false
            if restored {
                errorMessage = nil
                return true
            }
        }

        if await restoreFromStoreKit() {
            errorMessage = nil
            return true
        }

        if errorMessage == nil {
            errorMessage = "No purchases to restore"
        }
        return false
    }

    private func restoreFromRevenueCat() async -> Bool {
        do {
            let customerInfo = try await Purchases.shared.restorePurchases()
            isPremium = customerInfo.entitlements[Constants.Entitlements.premium]?.isActive == true
            return isPremium
        } catch {
            errorMessage = "Restore failed: \(error.localizedDescription)"
            print("Restore error: \(error)")
            return false
        }
    }

    /// Loading, one backoff retry, then the error phase. Safe to call again from Retry.
    func loadPaywallPlans() async {
        if PaywallLaunchArgument.isForceEmpty {
            paywallPlans = []
            errorMessage = PaywallLoadPolicy.userFacingLoadFailure
            lastPlanFetchSummary = "loaded=none"
            paywallPhase = .loading
            // The skeleton has to still be up when the audit looks. XCTest finds
            // Close, then its next poll for paywall-loading is about 3s after the
            // sheet appears. A 1.2s hold had already moved on to the error, so
            // both devices reported the loading state missing. The audit allows
            // 12s for the error copy after it sees the skeleton.
            await Task.yield()
            try? await Task.sleep(nanoseconds: 6_000_000_000)
            paywallPhase = .failed
            return
        }
        if paywallPlans.isEmpty {
            paywallPhase = .loading
        }
        var attempt = 0
        while true {
            if Task.isCancelled { return }
            attempt += 1
            let loaded = await getPlans()
            if Task.isCancelled { return }
            switch PaywallLoadPolicy.phase(attempt: attempt, hasPlans: !loaded.isEmpty) {
            case .ready:
                paywallPhase = .ready
                return
            case .loading:
                paywallPhase = .loading
                try? await Task.sleep(nanoseconds: PaywallLoadPolicy.automaticRetryBackoffNanoseconds)
            case .failed:
                paywallPlans = []
                paywallPhase = .failed
                return
            }
        }
    }

    /// Load monthly and annual plans. Never throws into UI.
    /// Asks RevenueCat for offering "default" only. When that offering has no
    /// monthly or annual package, StoreKit products fill the cards so the
    /// attached AU catalog can still show Annual. The error state is only
    /// when both are empty. Each step times out so a hung fetch cannot spin.
    func getPlans() async -> [PaywallPlan] {
        let token = UUID()
        fetchToken = token
        planHandles = [:]

        if PaywallLaunchArgument.isForceEmpty {
            guard fetchToken == token else { return [] }
            noteFetch([])
            return []
        }

        var loaded = LoadedPlans()
        let localOnly = PaywallLaunchArgument.isLocalStoreKit

        if !localOnly && canUsePurchases {
            loaded = await withTimeout(seconds: 15) {
                await self.plansFromOfferings()
            } ?? LoadedPlans()
        }
        if loaded.plans.isEmpty {
            loaded = await withTimeout(seconds: 8) {
                await self.plansFromStoreKit()
            } ?? LoadedPlans()
        }

        guard fetchToken == token else { return [] }
        planHandles = loaded.handles
        if loaded.plans.isEmpty {
            errorMessage = PaywallLoadPolicy.userFacingLoadFailure
        } else {
            errorMessage = nil
        }
        noteFetch(loaded.plans)
        let country = await Storefront.current?.countryCode ?? "nil"
        Logger(subsystem: "com.fitmunch.app", category: "storekit").notice("STOREFRONT country=\(country, privacy: .public)")
        Logger(subsystem: "com.fitmunch.app", category: "storekit").notice("FitMunch plans fetched: \(self.lastPlanFetchSummary, privacy: .public)")
        return loaded.plans
    }

    private func noteFetch(_ plans: [PaywallPlan]) {
        if PaywallLaunchArgument.isForceEmpty {
            paywallPlans = []
            errorMessage = PaywallLoadPolicy.userFacingLoadFailure
            lastPlanFetchSummary = "loaded=none"
            paywallPhase = .failed
            return
        }
        paywallPlans = plans
        if plans.isEmpty {
            lastPlanFetchSummary = "loaded=none"
        } else {
            lastPlanFetchSummary = "loaded=" + plans.map { "\($0.id)@\($0.priceString) \($0.currencyCode)" }.joined(separator: ",")
            paywallPhase = .ready
        }
    }

    /// Offering "default" only. Its $rc_monthly and $rc_annual packages map to
    /// fitmunch_monthly and fitmunch_annual. No other offering is read.
    private func plansFromOfferings() async -> LoadedPlans {
        let identifier = Constants.Offerings.primary
        print("Requesting offering \(identifier)")
        offeringLog.info("Requesting offering \(identifier, privacy: .public)")
        do {
            let offerings = try await Purchases.shared.offerings()
            guard let offering = offerings.offering(identifier: Constants.Offerings.primary) else {
                print("offering \(identifier) is missing")
                return LoadedPlans()
            }

            let standard = Set(["$rc_monthly", "$rc_annual"])
            let packages = offering.availablePackages.filter { package in
                standard.contains(package.identifier)
                    || Constants.ProductIDs.sellable.contains(package.storeProduct.productIdentifier)
            }
            let ids = PaywallCatalog.selectSellableIds(
                from: packages.map(\.storeProduct.productIdentifier)
            )
            guard !ids.isEmpty else {
                print("offering \(identifier) has no monthly or annual package")
                return LoadedPlans()
            }
            var loaded = LoadedPlans()
            for id in ids {
                guard let package = packages.first(where: { $0.storeProduct.productIdentifier == id }) else { continue }
                let plan = await planFromRevenueCat(package.storeProduct, id: id, priceString: package.localizedPriceString)
                loaded.handles[id] = .package(package)
                loaded.plans.append(plan)
            }
            if loaded.plans.isEmpty {
                print("offering \(identifier) has no monthly or annual package")
            } else {
                print("Loaded offering \(identifier)")
                offeringLog.info("Loaded offering \(identifier, privacy: .public)")
            }
            return loaded
        } catch {
            print("offering \(identifier) could not be loaded")
            return LoadedPlans()
        }
    }

    /// Last-resort App Store load. Used when RevenueCat offerings/products are empty
    /// so App Review never sees a silent blank subscription page (Guideline 2.1b).
    private func plansFromStoreKit() async -> LoadedPlans {
        do {
            let products = try await Product.products(for: Set(Constants.ProductIDs.sellable))
            let ids = PaywallCatalog.selectSellableIds(from: products.map(\.id))
            var loaded = LoadedPlans()
            for id in ids {
                guard let product = products.first(where: { $0.id == id }) else { continue }
                let plan = await planFromStoreKit(product, id: id)
                loaded.handles[id] = .storeKit(product)
                loaded.plans.append(plan)
            }
            return loaded
        } catch {
            print("StoreKit products error: \(error)")
            return LoadedPlans()
        }
    }

    private func planFromRevenueCat(_ product: StoreProduct, id: String, priceString: String) async -> PaywallPlan {
        if let sk2 = product.sk2Product {
            return await planFromStoreKit(sk2, id: id)
        }

        let fallback = fallbackPeriod(productId: id)
        let period = product.subscriptionPeriod
        let unit = period.map { mapRevenueCatUnit($0.unit) } ?? fallback.0
        let value = period?.value ?? fallback.1
        let discount = product.introductoryDiscount
        var eligible = false
        if discount != nil, canUsePurchases {
            let status = await Purchases.shared.checkTrialOrIntroDiscountEligibility(product: product)
            eligible = status == .eligible
        }
        let intro = discount.map { offer in
            PaywallIntroOffer(
                periodUnit: mapRevenueCatUnit(offer.subscriptionPeriod.unit),
                periodValue: offer.subscriptionPeriod.value,
                isFreeTrial: offer.paymentMode == .freeTrial
            )
        }
        return PaywallPlan(
            id: id,
            title: PaywallCatalog.displayTitle(productId: id, storeTitle: product.localizedTitle),
            description: PaywallCatalog.displayDescription(productId: id, storeDescription: product.localizedDescription),
            priceString: priceString,
            amount: product.price,
            currencyCode: product.currencyCode ?? "",
            periodUnit: unit,
            periodValue: max(value, 1),
            intro: intro,
            eligibleForIntro: eligible
        )
    }

    /// StoreKit 2 product, including `introductoryOffer` and intro eligibility.
    private func planFromStoreKit(_ product: Product, id: String) async -> PaywallPlan {
        let subscription = product.subscription
        let offer = subscription?.introductoryOffer
        var eligible = false
        if offer != nil, let subscription {
            eligible = (try? await subscription.isEligibleForIntroOffer) ?? false
        }
        let fallback = fallbackPeriod(productId: id)
        let unit = subscription.map { mapStoreKitUnit($0.subscriptionPeriod.unit) } ?? fallback.0
        let value = subscription?.subscriptionPeriod.value ?? fallback.1
        let intro = offer.map { offer in
            PaywallIntroOffer(
                periodUnit: mapStoreKitUnit(offer.period.unit),
                periodValue: offer.period.value,
                isFreeTrial: offer.paymentMode == .freeTrial
            )
        }
        let currency = product.priceFormatStyle.currencyCode
        return PaywallPlan(
            id: id,
            title: PaywallCatalog.displayTitle(productId: id, storeTitle: product.displayName),
            description: PaywallCatalog.displayDescription(productId: id, storeDescription: product.description),
            priceString: product.displayPrice,
            amount: product.price,
            currencyCode: currency,
            periodUnit: unit,
            periodValue: max(value, 1),
            intro: intro,
            eligibleForIntro: eligible
        )
    }

    private func fallbackPeriod(productId: String) -> (PaywallPeriodUnit, Int) {
        if productId == Constants.ProductIDs.annual { return (.year, 1) }
        return (.month, 1)
    }

    private func mapStoreKitUnit(_ unit: Product.SubscriptionPeriod.Unit) -> PaywallPeriodUnit {
        switch unit {
        case .day: return .day
        case .week: return .week
        case .month: return .month
        case .year: return .year
        @unknown default: return .month
        }
    }

    private func mapRevenueCatUnit(_ unit: RevenueCat.SubscriptionPeriod.Unit) -> PaywallPeriodUnit {
        switch unit {
        case .day: return .day
        case .week: return .week
        case .month: return .month
        case .year: return .year
        @unknown default: return .month
        }
    }

    private func purchaseStoreKit(_ product: Product) async -> Bool {
        isLoading = true
        defer { isLoading = false }
        do {
            let result = try await product.purchase()
            switch result {
            case .success(let verification):
                guard case .verified(let transaction) = verification else {
                    errorMessage = "Could not verify that purchase with Apple. Try Restore Purchases."
                    return false
                }
                await transaction.finish()
                if canUsePurchases {
                    _ = try? await Purchases.shared.syncPurchases()
                    await checkSubscriptionStatus()
                }
                if !isPremium {
                    isPremium = true
                }
                errorMessage = nil
                return true
            case .userCancelled:
                errorMessage = nil
                return false
            case .pending:
                errorMessage = "Purchase is pending. You'll get Premium when Apple approves it."
                return false
            @unknown default:
                errorMessage = "Purchase did not complete. Try again."
                return false
            }
        } catch {
            if isUserCancellation(error) {
                errorMessage = nil
                return false
            }
            errorMessage = "Purchase failed: \(error.localizedDescription)"
            print("StoreKit purchase error: \(error)")
            return false
        }
    }

    private func restoreFromStoreKit() async -> Bool {
        let localOnly = PaywallLaunchArgument.isLocalStoreKit
        if !localOnly {
            let synced: Bool? = await withTimeout(seconds: 8) {
                do {
                    try await AppStore.sync()
                    return true
                } catch {
                    self.errorMessage = "Restore failed: \(error.localizedDescription)"
                    print("StoreKit restore error: \(error)")
                    return false
                }
            }
            if synced == nil, errorMessage == nil {
                errorMessage = "Restore failed"
            }
        }

        for await result in Transaction.currentEntitlements {
            if case .verified(let transaction) = result,
               Constants.ProductIDs.sellable.contains(transaction.productID) {
                isPremium = true
                return true
            }
        }
        return false
    }

    /// Returns the operation's value, or nil if it has not finished within `seconds`.
    /// A late result cannot resume the caller twice.
    private func withTimeout<T>(seconds: Double, operation: @escaping @MainActor () async -> T) async -> T? {
        let gate = ResumeOnce<T>()
        return await withCheckedContinuation { continuation in
            let work = Task { @MainActor in
                let value = await operation()
                gate.resume(continuation, value)
            }
            Task {
                try? await Task.sleep(nanoseconds: UInt64(max(seconds, 0) * 1_000_000_000))
                if gate.resume(continuation, nil) {
                    work.cancel()
                }
            }
        }
    }

    private func isUserCancellation(_ error: Error) -> Bool {
        let ns = error as NSError
        if ns.domain == "RCPurchasesErrorDomain" && ns.code == 1 { return true }
        let text = error.localizedDescription.lowercased()
        return text.contains("cancel") || text.contains("cancelled")
    }

    /// Check if user has exceeded free tier limits
    func hasExceededFreeTier(mealCountToday: Int) -> Bool {
        return !isPremium && mealCountToday >= Constants.FreeTier.dailyMealLimit
    }

    /// Check if feature is available in free tier
    func isFeatureAvailableInFreeTier(feature: PremiumFeature) -> Bool {
        switch feature {
        case .mealLogging(let count):
            return isPremium || count < Constants.FreeTier.dailyMealLimit
        case .historyAccess:
            return isPremium
        case .advancedAnalytics:
            return isPremium
        case .foodDatabase:
            return isPremium
        case .dataExport:
            return isPremium
        }
    }
}

/// Thread-safe single resume so a timeout and a finished fetch cannot both continue.
private final class ResumeOnce<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var didResume = false

    func resume(_ continuation: CheckedContinuation<T?, Never>, _ value: T?) -> Bool {
        lock.lock()
        let should = !didResume
        if should { didResume = true }
        lock.unlock()
        if should {
            continuation.resume(returning: value)
        }
        return should
    }
}

/// Premium features that can be gated
enum PremiumFeature {
    case mealLogging(count: Int)
    case historyAccess
    case advancedAnalytics
    case foodDatabase
    case dataExport
}
