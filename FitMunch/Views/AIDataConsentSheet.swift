import SwiftUI

/// Guideline 5.1.2(i). One sheet, two buttons, shared by Coach, Scan, and Plan.
struct AIDataConsentSheet: View {
    var onAllow: () -> Void
    var onNotNow: () -> Void
    @ObservedObject private var consent = AIDataConsent.shared

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Spacing.four) {
                    ForEach(Array(consent.disclosure.paragraphs.enumerated()), id: \.offset) { _, paragraph in
                        Text(paragraph)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    if let url = URL(string: consent.disclosure.privacyUrl) {
                        Link("Privacy Policy", destination: url)
                            .accessibilityIdentifier("ai-consent-privacy")
                    }
                    Text("Disclosure version \(consent.disclosure.version)")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("ai-consent-version")
                }
                .padding(Theme.Spacing.four)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .background(Theme.surface)
            .navigationTitle("AI data")
            .navigationBarTitleDisplayMode(.inline)
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: Theme.Spacing.two) {
                    Button("Allow", action: onAllow)
                        .buttonStyle(PrimaryButtonStyle())
                        .accessibilityIdentifier("ai-consent-allow")
                    Button("Not now", action: onNotNow)
                        .font(.system(size: 17, weight: .semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .accessibilityIdentifier("ai-consent-not-now")
                }
                .padding(.horizontal, Theme.Spacing.four)
                .padding(.vertical, Theme.Spacing.three)
                .background(Theme.surface)
            }
        }
        .accessibilityIdentifier("ai-consent-sheet")
        .task { await consent.loadDisclosure() }
    }
}

enum AIConsentCopy {
    static let coachBlocked = "Coach stays off until you allow it in Me, Privacy."
    static let scanBlocked = "Receipt scan stays off until you allow it in Me, Privacy."
    static let planBlocked = "Meal plans stay off until you allow it in Me, Privacy."
}

struct HealthDisclaimer: View {
    var body: some View {
        Text("These are estimates, not medical advice.")
            .font(.footnote)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("health-disclaimer")
    }
}
