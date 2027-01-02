import XCTest
@testable import FitMunch

/// Build 14 Round 0 locked tests (written before any build). Scope I1, I3, I4.
/// LOCKED on branch build14/tests-first. The builder may not edit, skip or delete this file.
/// Source checks read the repo from #filePath, which is the CI checkout on the macos-26 runner.
final class Build14Round0Tests: XCTestCase {
    private var repoRoot: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    }

    private func source(_ relative: String) throws -> String {
        try String(contentsOf: repoRoot.appendingPathComponent(relative), encoding: .utf8)
    }

    // MARK: I1 consent wording, version and source

    func testI1_ConsentSheetLinksThePrivacyPolicy() throws {
        let sheet = try source("FitMunch/Views/AIDataConsentSheet.swift")
        XCTAssertTrue(
            sheet.contains("fitmunch.com.au/privacy") || sheet.contains("Link(") || sheet.contains("ai-consent-privacy"),
            "I1 FAIL: the AI consent sheet has no privacy policy link"
        )
    }

    func testI1_ConsentSheetTextComesFromTheServerDisclosure() throws {
        let sheet = try source("FitMunch/Views/AIDataConsentSheet.swift")
        let consent = try source("FitMunch/Utilities/AIDataConsent.swift")
        XCTAssertTrue(
            (sheet + consent).localizedCaseInsensitiveContains("disclosure"),
            "I1 FAIL: consent text is hard-coded in the binary, not served by the server disclosure"
        )
    }

    func testI1_ClientSendsAndReadsTheConsentVersion() throws {
        let consent = try source("FitMunch/Utilities/AIDataConsent.swift")
        let api = try source("FitMunch/Networking/APIClient.swift")
        XCTAssertTrue(consent.localizedCaseInsensitiveContains("version"), "I1 FAIL: the app never sends the consent version it agreed to")
        XCTAssertTrue(api.localizedCaseInsensitiveContains("aiDataConsentVersion"), "I1 FAIL: the app never reads the stored consent version from /auth/me")
    }

    func testI1_OldConsentUsersAreAskedAgain() throws {
        let consent = try source("FitMunch/Utilities/AIDataConsent.swift")
        XCTAssertTrue(
            consent.contains("needsPrompt") && consent.localizedCaseInsensitiveContains("version"),
            "I1 FAIL: needsPrompt only checks for a stored choice, so a user who agreed to the old wording is never re-asked"
        )
    }

    // MARK: I4 consent race

    func testI4_ConsentSaveIsAwaitedBeforeTheFirstAICall() throws {
        let consent = try source("FitMunch/Utilities/AIDataConsent.swift")
        XCTAssertFalse(
            consent.contains("_ = try? await APIClient.request("),
            "I4 FAIL: the consent save runs in a detached Task and its result is thrown away"
        )
        XCTAssertTrue(
            consent.contains("func allow(userId: String?) async"),
            "I4 FAIL: allow(userId:) is not async, so callers cannot wait for the server to store consent"
        )
        let callers: [(String, String)] = [
            ("FitMunch/Views/CoachView.swift", "send()"),
            ("FitMunch/Views/ReceiptScanView.swift", "runScan(next)"),
            ("FitMunch/Views/MealPlanView.swift", "await generate()"),
        ]
        for (file, call) in callers {
            let text = try source(file)
            guard let allowRange = text.range(of: "consent.allow(userId: auth.user?.id)") else {
                XCTFail("I4 FAIL: \(file) no longer calls consent.allow")
                continue
            }
            let after = text[allowRange.upperBound...]
            guard let callRange = after.range(of: call) else {
                XCTFail("I4 FAIL: \(file) does not start \(call) after Allow")
                continue
            }
            let between = String(after[..<callRange.lowerBound])
            XCTAssertTrue(
                between.contains("await consent.allow"),
                "I4 FAIL: \(file) starts \(call) before the consent save has finished"
            )
        }
    }

    // MARK: I4 honest paywall

    func testI4_TrialTimelineDoesNotPromiseAReminderUnlessOneIsScheduled() throws {
        let intro = PaywallIntroOffer(periodUnit: .day, periodValue: 14, isFreeTrial: true)
        let timeline = PaywallPricing.trialTimeline(intro: intro, eligible: true)
        let catalog = try source("FitMunch/Utilities/PaywallCatalog.swift")
        let paywall = try source("FitMunch/Views/PaywallView.swift")
        let schedules = (catalog + paywall).contains("UNUserNotificationCenter")
            || (catalog + paywall).contains("UNMutableNotificationContent")
        if !schedules {
            XCTAssertFalse(
                timeline?.reminder.localizedCaseInsensitiveContains("reminder") ?? false,
                "I4 FAIL: the paywall shows '\(timeline?.reminder ?? "")' but no notification is scheduled"
            )
        }
    }

    func testI4_PaywallDoesNotClaimTheCoachKnowsYourShop() {
        let titles = PaywallBenefits.rows.map { $0.title }
        XCTAssertFalse(
            titles.contains { $0.localizedCaseInsensitiveContains("knows your shop") },
            "I4 FAIL: paywall benefit claims the AI coach knows your shop, but Coach gets no pantry input: \(titles)"
        )
    }

    // MARK: I3 deletion

    func testI3_DeleteDialogDoesNotSaySubscriptionsAreDeleted() throws {
        let settings = try source("FitMunch/Views/SettingsView.swift")
        XCTAssertFalse(
            settings.contains("progress and subscriptions) on all devices"),
            "I3 FAIL: the delete dialog says subscriptions are deleted, but Apple billing continues"
        )
    }

    func testI3_DeleteDialogTellsAppleSubscribersBillingContinuesAndOffersManageSubscription() throws {
        let settings = try source("FitMunch/Views/SettingsView.swift")
        guard let start = settings.range(of: ".alert(\"Delete Account\"") else {
            return XCTFail("I3 FAIL: Delete Account alert missing")
        }
        let alert = String(settings[start.lowerBound...].prefix(1600))
        XCTAssertTrue(alert.localizedCaseInsensitiveContains("billing"), "I3 FAIL: delete dialog does not say Apple billing continues")
        XCTAssertTrue(alert.contains("Manage Subscription"), "I3 FAIL: delete dialog offers no Manage Subscription")
    }

    func testI3_DeleteFailureIsShownAndLocalDataIsWipedOnSuccess() throws {
        let settings = try source("FitMunch/Views/SettingsView.swift")
        let auth = try source("FitMunch/Networking/AuthManager.swift")
        XCTAssertFalse(
            settings.contains("Task { _ = await auth.deleteAccount() }"),
            "I3 FAIL: the delete result is discarded, so a failure is silent"
        )
        guard let start = auth.range(of: "func deleteAccount() async -> Bool") else {
            return XCTFail("I3 FAIL: deleteAccount missing")
        }
        let body = String(auth[start.lowerBound...].prefix(1400))
        XCTAssertTrue(
            body.localizedCaseInsensitiveContains("wipe") || body.localizedCaseInsensitiveContains("clearLocal")
                || body.contains("modelContext") || body.contains("UserDefaults"),
            "I3 FAIL: a successful deletion only logs out, so on-device logs stay for the next account"
        )
    }
}
