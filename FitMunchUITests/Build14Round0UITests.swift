import XCTest

/// Build 14 Round 0 locked UI tests (written before any build). Scope I1, I3, I4, I7.
/// LOCKED on branch build14/tests-first. The builder may not edit, skip or delete this file.
/// Local StoreKit (FitMunchProducts.storekit) via the FitMunchStoreKit scheme for paywall prices.
final class Build14Round0UITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = true
    }

    private func launch(_ arguments: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = arguments
        app.launch()
        return app
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func anyLabel(_ app: XCUIApplication, contains text: String) -> Bool {
        let predicate = NSPredicate(format: "label CONTAINS[c] %@", text)
        return app.descendants(matching: .any).matching(predicate).firstMatch.exists
    }

    private func scrollTo(_ element: XCUIElement, in app: XCUIApplication) {
        var hops = 0
        while !element.exists, hops < 8 {
            app.swipeUp()
            hops += 1
        }
    }

    /// I1: the consent sheet names the providers, links the privacy policy and carries its disclosure version.
    func testI1_ConsentSheetHasPrivacyLinkAndVersion() {
        let app = launch(["-AuditConsentPrompt", "-ForceLightMode"])
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 20), "I1 FAIL: tab bar missing")
        openTab("Coach", in: app)
        let suggestion = app.buttons["coach-suggestion"].firstMatch
        if suggestion.waitForExistence(timeout: 12) { suggestion.tap() }
        let sheet = app.descendants(matching: .any)["ai-consent-sheet"].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 8) || app.buttons["ai-consent-allow"].waitForExistence(timeout: 2), "I1 FAIL: consent sheet did not appear")
        shot(app, "b14-i1-consent-sheet")
        let privacy = app.descendants(matching: .any)["ai-consent-privacy"].firstMatch
        XCTAssertTrue(
            privacy.exists || app.links["Privacy Policy"].exists || app.buttons["Privacy Policy"].exists,
            "I1 FAIL: consent sheet has no privacy policy link"
        )
        XCTAssertTrue(
            app.descendants(matching: .any)["ai-consent-version"].firstMatch.exists,
            "I1 FAIL: consent sheet shows no disclosure version"
        )
        XCTAssertTrue(anyLabel(app, contains: "OpenRouter"), "I1 FAIL: consent sheet does not name OpenRouter")
    }

    /// I3: the delete dialog is honest about Apple billing and offers Manage Subscription.
    func testI3_DeleteDialogIsHonestAboutAppleBilling() {
        let app = launch(["-ReviewGuards", "-ForceLightMode"])
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 20), "I3 FAIL: tab bar missing")
        openTab("Me", in: app)
        let row = app.buttons["settings-delete-account"]
        scrollTo(row, in: app)
        XCTAssertTrue(row.waitForExistence(timeout: 4), "I3 FAIL: Delete Account row missing")
        row.tap()
        let delete = app.buttons["Delete Everything"]
        XCTAssertTrue(delete.waitForExistence(timeout: 6), "I3 FAIL: delete confirmation did not appear")
        shot(app, "b14-i3-delete-dialog")
        XCTAssertFalse(anyLabel(app, contains: "progress and subscriptions"), "I3 FAIL: dialog says subscriptions are deleted")
        XCTAssertTrue(anyLabel(app, contains: "billing"), "I3 FAIL: dialog does not say Apple billing continues")
        XCTAssertTrue(
            app.buttons["Manage Subscription"].exists || app.alerts.buttons["Manage Subscription"].exists,
            "I3 FAIL: dialog offers no Manage Subscription"
        )
        app.buttons["Cancel"].firstMatch.tap()
    }

    /// I4: the paywall makes no promise the build does not keep.
    func testI4_PaywallIsHonest() {
        let app = launch(["-ReviewGuards", "-ForceLightMode"])
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 20), "I4 FAIL: tab bar missing")
        openTab("Me", in: app)
        let upgrade = app.buttons["Upgrade to Premium"].firstMatch
        scrollTo(upgrade, in: app)
        guard upgrade.waitForExistence(timeout: 4) else {
            shot(app, "b14-i4-no-upgrade")
            return XCTFail("I4 FAIL: Upgrade to Premium not reachable on Me for the review account")
        }
        upgrade.tap()
        XCTAssertTrue(app.descendants(matching: .any)["paywall-feature-0"].firstMatch.waitForExistence(timeout: 10), "I4 FAIL: paywall did not open")
        shot(app, "b14-i4-paywall")
        XCTAssertFalse(anyLabel(app, contains: "knows your shop"), "I4 FAIL: paywall claims the AI coach knows your shop")
        let reminder = app.descendants(matching: .any)["paywall-trial-reminder"].firstMatch
        if reminder.exists {
            XCTAssertFalse(reminder.label.localizedCaseInsensitiveContains("reminder"), "I4 FAIL: paywall promises a reminder that is never scheduled: \(reminder.label)")
        }
    }

    /// I7: Coach, Plan and Scan each show a health disclaimer, and a Sources screen exists.
    func testI7_HealthDisclaimerOnCoachPlanAndScan() {
        let app = launch(["-ReviewGuards", "-ForceLightMode"])
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 20), "I7 FAIL: tab bar missing")
        for tab in ["Coach", "Plan", "Scan"] {
            openTab(tab, in: app)
            sleep(1)
            shot(app, "b14-i7-\(tab.lowercased())")
            XCTAssertTrue(
                anyLabel(app, contains: "not medical advice") || app.descendants(matching: .any)["health-disclaimer"].firstMatch.exists,
                "I7 FAIL: \(tab) shows no health disclaimer"
            )
        }
        openTab("Me", in: app)
        let sources = app.descendants(matching: .any)["me-sources"].firstMatch
        scrollTo(sources, in: app)
        XCTAssertTrue(sources.exists || app.buttons["Sources"].exists, "I7 FAIL: no Sources screen on Me")
    }
}
