import SwiftUI

/// Paywall screen for subscription purchases. Prices and trial copy come from StoreKit.
struct PaywallView: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject private var premiumManager = PremiumManager.shared
    @State private var selectedPlan: PaywallPlan?
    @State private var showRestoreAlert = false
    @State private var restoreMessage = ""
    @State private var showErrorAlert = false
    @State private var alertError = ""
    @State private var purchaseSuccessTick = 0
    @State private var successDetail: String?

    private var plans: [PaywallPlan] { premiumManager.paywallPlans }
    private var isLoadingPlans: Bool { premiumManager.paywallPhase == .loading && plans.isEmpty }
    private var plansLoadFailed: Bool { premiumManager.paywallPhase == .failed && plans.isEmpty }

    private var displayPlans: [PaywallPlan] {
        plans.sorted { lhs, rhs in
            let rank: (PaywallPlan) -> Int = { plan in
                plan.id == Constants.ProductIDs.annual ? 0 : 1
            }
            return rank(lhs) < rank(rhs)
        }
    }

    private var monthlyAmount: Decimal? {
        plans.first { plan in plan.id == Constants.ProductIDs.monthly }?.amount
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 6) {
                    headerSection
                    if isLoadingPlans {
                        paywallLoadingCards
                    }
                    benefitsSection
                    if plansLoadFailed {
                        emptyPlansSection
                    }
                    if let timeline = trialTimeline {
                        trialTimelineSection(timeline)
                    }
                }
                .padding(.horizontal)
                .padding(.top, 2)
                .padding(.bottom, 8)
            }
            .contentMargins(.top, 0, for: .scrollContent)
            .accessibilityIdentifier("paywall-root")
            .navigationBarTitleDisplayMode(.inline)
            .background(Theme.surface.ignoresSafeArea())
            .toolbarBackground(Theme.surface, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.body.weight(.semibold))
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("Close")
                    .accessibilityIdentifier("paywall-close")
                }
            }
            .refreshable {
                await loadPlansWithRetry()
            }
            // Plans and the purchase row stay pinned, above the home indicator.
            // Inside the scroll, Restore ended at 971pt and Terms at 1023pt on a
            // 956pt phone, so the monthly price was readable and the legal row was not.
            .safeAreaInset(edge: .bottom, spacing: 8) {
                VStack(spacing: 0) {
                    if !plans.isEmpty {
                        pricingSection
                            .padding(.top, 4)
                            .padding(.bottom, 2)
                    }
                    bottomBar
                }
                .padding(.horizontal)
                .background(Theme.surface.ignoresSafeArea(edges: .bottom))
            }
            .alert("Couldn't complete that", isPresented: $showErrorAlert) {
                Button("Retry") {
                    Task { await loadPlansWithRetry() }
                }
                Button("OK", role: .cancel) { }
            } message: {
                Text(alertError)
            }
            .alert("Restore Purchases", isPresented: $showRestoreAlert) {
                Button("OK", role: .cancel) { }
            } message: {
                Text(restoreMessage)
            }
            .task {
                await loadPlansWithRetry()
            }
            .sensoryFeedback(.success, trigger: purchaseSuccessTick)
            .overlay {
                if let successDetail {
                    successCard(successDetail)
                }
            }
        }
    }

    private func successCard(_ detail: String) -> some View {
        VStack(spacing: Theme.Spacing.four) {
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 48))
                .foregroundStyle(Theme.brandGreen)
            Text("You're in")
                .font(.title2.weight(.bold))
            Text(detail)
                .font(.body)
                .multilineTextAlignment(.center)
                .foregroundStyle(Theme.secondaryText)
            Button("Continue") { dismiss() }
                .buttonStyle(PrimaryButtonStyle())
        }
        .padding(Theme.Spacing.six)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.surface.ignoresSafeArea())
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("paywall-success")
    }

    // MARK: - Sections

    private var headerSection: some View {
        VStack(spacing: 8) {
            Text("Eat to your goals with every shop")
                .font(.title.weight(.bold))
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity)
                .accessibilityIdentifier("paywall-headline")
        }
    }

    private var benefitsSection: some View {
        VStack(spacing: 0) {
            ForEach(Array(PaywallBenefits.rows.enumerated()), id: \.element.title) { index, row in
                BenefitRow(
                    icon: row.icon,
                    title: row.title,
                    tint: Theme.green,
                    identifier: "paywall-feature-\(index)"
                )
            }
        }
    }

    @ViewBuilder
    private func trialTimelineSection(_ timeline: PaywallPricing.TrialTimeline) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            timelineRow("1", timeline.today, identifier: "paywall-trial-today")
            timelineRow("2", timeline.reminder, identifier: "paywall-trial-reminder")
            timelineRow("3", timeline.billed, identifier: "paywall-trial-billing")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("paywall-trial-timeline")
    }

    private func timelineRow(_ step: String, _ text: String, identifier: String) -> some View {
        HStack(spacing: 12) {
            Text(step)
                .font(.caption.weight(.bold))
                .foregroundColor(.white)
                .frame(width: 22, height: 22)
                .background(Theme.buttonGreen)
                .clipShape(Circle())
            Text(text)
                .font(.subheadline)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(identifier)
    }

    @ViewBuilder
    private var pricingSection: some View {
        if !plans.isEmpty {
            // Side by side saves one card of height. fixedSize keeps the pinned block
            // at the tallest card, so the equal-height cards cannot grow to fill the inset.
            HStack(alignment: .top, spacing: 8) {
                ForEach(displayPlans) { plan in
                    PackageCard(
                        plan: plan,
                        monthlyAmount: monthlyAmount,
                        isSelected: selectedPlan?.id == plan.id,
                        brandGreen: Theme.green,
                        action: { selectedPlan = plan }
                    )
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("paywall-plans")
        }
    }

    private var emptyPlansSection: some View {
        VStack(spacing: 12) {
            Image(systemName: "exclamationmark.triangle")
                .font(.system(size: 24))
                .foregroundStyle(Color(red: 180.0 / 255, green: 83.0 / 255, blue: 9.0 / 255))
            Text("Couldn't load plans")
                .font(.headline.weight(.semibold))
                .accessibilityIdentifier("paywall-error")
                .accessibilityLabel(PaywallLoadPolicy.userFacingLoadFailure)
            Text("Check your connection and try again.")
                .font(.subheadline)
                .foregroundStyle(Theme.fmSecondary)
                .multilineTextAlignment(.center)
            Button {
                Task { await loadPlansWithRetry() }
            } label: {
                Text("Try again")
                    .font(.headline.weight(.semibold))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 50)
                    .accessibilityIdentifier("paywall-retry")
            }
            .background(Theme.fmBrand)
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            .accessibilityIdentifier("paywall-retry")
            legalButton("Restore Purchases", identifier: "paywall-restore-inline") {
                Task { await restore() }
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity)
        .background(Theme.fmSurface)
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(Theme.fmSeparator, lineWidth: 1)
        )
    }

    @ViewBuilder
    private var sandboxProbeSection: some View {
        #if DEBUG
        if PaywallLaunchArgument.isSandboxProbe {
            Text(premiumManager.lastPlanFetchSummary.isEmpty ? "probe:pending" : "probe:\(premiumManager.lastPlanFetchSummary)")
                .font(.caption2)
                .foregroundColor(Theme.secondaryText)
                .accessibilityIdentifier("sandbox-probe-summary")
        }
        #endif
    }

    private var bottomBar: some View {
        VStack(spacing: 4) {
            sandboxProbeSection
            if let plan = selectedPlan, !plans.isEmpty {
                Text(renewalLine(plan))
                    .font(.footnote)
                    .foregroundStyle(Theme.fmSecondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("paywall-renewal")
                subscribeButton(plan)
            }
            legalLinks
        }
        .padding(.top, 4)
        .padding(.bottom, 4)
        .frame(maxWidth: .infinity)
    }

    /// One 44pt row. Stacking Restore under Terms pushed both past the screen.
    private var legalLinks: some View {
        HStack(spacing: 4) {
            if !plansLoadFailed {
                legalButton("Restore Purchases", identifier: "paywall-restore") {
                    Task { await restore() }
                }
            }
            legalButton("Terms of Use", identifier: "paywall-terms") {
                open("https://fitmunch.com.au/terms")
            }
            legalButton("Privacy Policy", identifier: "paywall-privacy") {
                open("https://fitmunch.com.au/privacy")
            }
        }
    }

    private func subscribeButton(_ plan: PaywallPlan) -> some View {
        let cta = PaywallPricing.cta(
            displayPrice: plan.priceString,
            periodUnit: plan.periodUnit,
            intro: plan.intro,
            eligible: plan.eligibleForIntro
        )
        return Button {
            Task { await purchase(plan) }
        } label: {
            if premiumManager.isLoading {
                Text("Confirming with the App Store")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.white)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 12)
                    .accessibilityIdentifier("paywall-confirming")
            } else {
                Text(cta.title)
                    .font(.system(size: 17, weight: .semibold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.9)
                    .foregroundColor(.white)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .frame(height: 44)
                    .padding(.horizontal, 12)
            }
        }
        .background(Theme.fmBrand)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .disabled(premiumManager.isLoading)
        .accessibilityIdentifier("paywall-subscribe")
        .accessibilityLabel(purchaseAccessibilityLabel(cta))
    }

    private func renewalLine(_ plan: PaywallPlan) -> String {
        let billing = PaywallPricing.renewalTerms(
            displayPrice: plan.priceString,
            periodUnit: plan.periodUnit,
            intro: plan.intro,
            eligible: plan.eligibleForIntro
        )
        guard plan.eligibleForIntro, let intro = plan.intro, intro.isFreeTrial, intro.periodUnit == .day else {
            return billing
        }
        let price = PaywallPricing.priceWithPeriod(displayPrice: plan.priceString, periodUnit: plan.periodUnit)
        return "\(intro.periodValue) days free, then \(price). Cancel anytime in Settings. \(billing)"
    }

    /// Two plan-shaped blocks. One accessibility name, so loading does not say it twice.
    private var paywallLoadingCards: some View {
        VStack(spacing: 12) {
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(Color(red: 230.0 / 255, green: 234.0 / 255, blue: 230.0 / 255))
                .frame(height: 88)
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(Color(red: 230.0 / 255, green: 234.0 / 255, blue: 230.0 / 255))
                .frame(height: 88)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading plans")
        .accessibilityIdentifier("paywall-loading")
    }

    private var trialTimeline: PaywallPricing.TrialTimeline? {
        guard let plan = selectedPlan else { return nil }
        return PaywallPricing.trialTimeline(intro: plan.intro, eligible: plan.eligibleForIntro)
    }

    private func purchaseAccessibilityLabel(_ cta: PaywallPricing.CTA) -> String {
        var parts = [cta.title]
        if cta.title.localizedCaseInsensitiveContains("trial") {
            parts.append("free trial")
        }
        if let subline = cta.subline {
            parts.append(subline)
        }
        if let timeline = trialTimeline {
            parts.append(timeline.today)
            parts.append(timeline.reminder)
            parts.append(timeline.billed)
        }
        return parts.joined(separator: ". ")
    }

    // MARK: - Methods

    /// Shows loading immediately. Retries once with backoff before the error state.
    /// The error is the only empty state. The screen keeps the headline, Retry, and Restore Purchases.
    private func loadPlansWithRetry() async {
        await premiumManager.loadPaywallPlans()
        if let current = selectedPlan, plans.contains(where: { plan in plan.id == current.id }) {
            return
        }
        selectedPlan = plans.first { plan in plan.id == Constants.ProductIDs.annual } ?? plans.first
    }

    private func restore() async {
        let success = await premiumManager.restorePurchases()
        restoreMessage = success
            ? "Purchases restored successfully!"
            : (premiumManager.errorMessage ?? "No purchases to restore")
        showRestoreAlert = true
    }

    private func purchase(_ plan: PaywallPlan) async {
        let success = await premiumManager.purchase(plan: plan)
        if success {
            successDetail = trialEndCopy(plan)
            purchaseSuccessTick += 1
            return
        }
        if let message = premiumManager.errorMessage, !message.isEmpty {
            alertError = message
            showErrorAlert = true
        }
    }

    /// Trial end is the intro length on the purchased product, counted from today.
    private func trialEndCopy(_ plan: PaywallPlan) -> String {
        if plan.eligibleForIntro, let intro = plan.intro, intro.isFreeTrial {
            if let end = PaywallPricing.trialEndDate(intro) {
                return "Your free trial ends \(end.formatted(date: .long, time: .omitted))."
            }
        }
        return "Premium is on."
    }

    /// 44pt target. The width test measures the element that carries the identifier.
    /// children: .ignore collapsed that element to the footnote line, about 20pt.
    private func legalButton(_ title: String, identifier: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.secondaryText)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(Rectangle())
                .accessibilityIdentifier(identifier)
        }
        .buttonStyle(PaywallLegalButtonStyle(identifier: identifier))
        .accessibilityIdentifier(identifier)
    }

    private func open(_ string: String) {
        if let url = URL(string: string) {
            UIApplication.shared.open(url)
        }
    }
}

/// Benefit lines that exist in this binary. No shopping list, so the week line
/// does not mention one.
enum PaywallBenefits {
    static let rows: [(icon: String, title: String)] = [
        ("doc.viewfinder", "Unlimited receipt scans + haul scores"),
        ("sparkles", "AI coach that knows your shop"),
        ("calendar", "High-protein week planned for you"),
        ("fork.knife", "Unlimited meal logging and full history"),
    ]
}

// MARK: - PackageCard

private struct PackageCard: View {
    let plan: PaywallPlan
    let monthlyAmount: Decimal?
    let isSelected: Bool
    let brandGreen: Color
    let action: () -> Void

    private var isAnnual: Bool { plan.id == Constants.ProductIDs.annual }

    private var priceLine: String {
        PaywallPricing.priceWithPeriod(displayPrice: plan.priceString, periodUnit: plan.periodUnit)
    }

    private var perWeek: String? {
        guard isAnnual else { return nil }
        return PaywallPricing.perWeekLabel(annual: plan.amount, currencyCode: plan.currencyCode)
    }

    private var savingsPercent: Int? {
        guard isAnnual, let monthlyAmount else { return nil }
        return PaywallPricing.savingsPercent(monthly: monthlyAmount, annual: plan.amount)
    }

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 4) {
                // Half width on a phone. If title, badge and check do not fit on one
                // line, the badge drops below the title instead of truncating it.
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        titleText
                        Spacer(minLength: 0)
                        if isAnnual { bestValueBadge }
                        checkmark
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline) {
                            titleText
                            Spacer(minLength: 0)
                            checkmark
                        }
                        if isAnnual { bestValueBadge }
                    }
                }
                // One line, scaled down, so a long price cannot grow the pinned block.
                Text(priceLine)
                    .font(.title3.weight(.bold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                    .accessibilityIdentifier("paywall-price-\(plan.id)")
                if let perWeek {
                    Text(perWeek)
                        .font(.subheadline.weight(.semibold))
                        .foregroundColor(Theme.secondaryText)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                        .accessibilityIdentifier("paywall-per-week-\(plan.id)")
                }
                if let savingsPercent {
                    Text("Save \(savingsPercent)%")
                        .font(.subheadline.weight(.semibold))
                        .foregroundColor(Theme.buttonGreen)
                        .accessibilityIdentifier("paywall-save-\(plan.id)")
                }
            }
            .padding(8)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(isSelected ? Theme.brandGreenSoft : Theme.fmSurface)
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .stroke(isSelected ? Theme.fmBrand : Theme.fmSeparator, lineWidth: isSelected ? 2 : 1)
            )
        }
        .buttonStyle(.plain)
        .frame(minHeight: 44)
        .accessibilityIdentifier("paywall-plan-\(plan.id)")
        .accessibilityLabel(voiceOverLabel)
    }

    private var titleText: some View {
        Text(plan.title)
            .font(.headline)
            .lineLimit(1)
            .minimumScaleFactor(0.75)
            .accessibilityIdentifier("paywall-plan-title-\(plan.id)")
    }

    private var bestValueBadge: some View {
        Text("Best value")
            .font(.footnote.weight(.semibold))
            .lineLimit(1)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(Color(red: 214.0 / 255, green: 235.0 / 255, blue: 221.0 / 255))
            .foregroundStyle(Color(red: 15.0 / 255, green: 95.0 / 255, blue: 46.0 / 255))
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    @ViewBuilder
    private var checkmark: some View {
        if isSelected {
            Image(systemName: "checkmark.circle.fill")
                .foregroundColor(brandGreen)
        }
    }

    private var voiceOverLabel: String {
        var parts = [plan.title, priceLine]
        if let perWeek {
            parts.append(perWeek)
        }
        if isAnnual {
            parts.append("Best value")
        }
        if let savingsPercent {
            parts.append("Save \(savingsPercent) percent")
        }
        return parts.joined(separator: ". ")
    }
}

/// Fixed 44pt hit target. Combine keeps the laid-out frame. Ignore shrank it to the text line.
private struct PaywallLegalButtonStyle: ButtonStyle {
    var identifier: String

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.secondaryText)
            .frame(maxWidth: .infinity)
            .frame(height: 44)
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(identifier)
            .accessibilityAddTraits(.isButton)
            .opacity(configuration.isPressed ? 0.75 : 1)
    }
}

/// Bordered system style hides its accessibility identifier on iOS 26.
/// Same two pills: Retry and Restore, 44pt tall, brand green label.
private struct PaywallChoiceButtonStyle: ButtonStyle {
    var identifier: String

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .foregroundStyle(Theme.brandGreen)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity, minHeight: 44)
            .padding(.horizontal, 12)
            .background(Capsule(style: .continuous).fill(Color(.secondarySystemBackground)))
            .overlay(Capsule(style: .continuous).stroke(Theme.brandGreen.opacity(0.45), lineWidth: 1))
            .opacity(configuration.isPressed ? 0.75 : 1)
            .accessibilityElement(children: .ignore)
            .accessibilityIdentifier(identifier)
            .accessibilityAddTraits(.isButton)
    }
}

private struct BenefitRow: View {
    let icon: String
    let title: String
    let tint: Color
    let identifier: String

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .font(.body)
                .foregroundColor(tint)
                .frame(width: 24, height: 24)
            Text(title)
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        // Not tappable, so no 44pt target needed.
        .frame(minHeight: 32)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(identifier)
    }
}

#Preview {
    PaywallView()
}
