import StoreKitTest
import UIKit
import XCTest

/// Check-only run for the build 12 promise rows FM-62, FM-63 and FM-64.
/// Real XCTAssert checks. Screenshots go to the xcresult and to
/// /tmp/fitmunch-promise-rows/. Nothing here purchases anything.
final class PromiseRowsUITests: XCTestCase {
    private let shotDir = "/tmp/fitmunch-promise-rows"
    /// Held for the whole FM-64 test so the local catalog stays alive beside the app.
    private var storeKit: SKTestSession?

    override func tearDownWithError() throws {
        storeKit = nil
    }

    override func setUpWithError() throws {
        continueAfterFailure = true
        XCUIDevice.shared.appearance = .light
        try? FileManager.default.createDirectory(
            atPath: shotDir,
            withIntermediateDirectories: true
        )
    }

    // MARK: - FM-62 and FM-63

    func testFM62AndFM63LiveAccount() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-ForceLightMode"]
        app.launch()

        // Build 12: a fresh launch lands on Sign In. Onboarding is walked only if it appears.
        signInQA(in: app)
        XCTAssertTrue(app.tabBars.firstMatch.exists, "Not on the tabs after sign-in")
        shot(app, "00-signed-in")

        // FM-63: a fresh account is asked before any scan.
        openTab("Scan", in: app)
        let library = app.buttons["scan-choose-library"]
        XCTAssertTrue(library.waitForExistence(timeout: 15), "scan-choose-library missing on a fresh account")
        library.tap()
        let sheet = app.descendants(matching: .any)["ai-consent-sheet"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "AI consent sheet did not appear before the first scan")
        let allow = app.buttons["ai-consent-allow"]
        let notNow = app.buttons["ai-consent-not-now"]
        XCTAssertTrue(allow.waitForExistence(timeout: 5), "ai-consent-allow missing")
        XCTAssertTrue(notNow.exists, "ai-consent-not-now missing")
        XCTAssertFalse(photoPickerIsShowing(in: app), "Photo picker opened before consent")
        shot(app, "01-fm63-consent-sheet")

        if notNow.exists { notNow.tap() }
        XCTAssertTrue(waitForGone(sheet, timeout: 8), "Consent sheet stayed after Not now")
        assertScanBlocked(in: app, "after Not now")
        shot(app, "02-fm63-blocked-after-not-now")

        // Me toggle: on, then off, then on again.
        openTab("Me", in: app)
        setAIConsent(on: true, in: app)
        shot(app, "03-fm63-me-consent-on")
        setAIConsent(on: false, in: app)
        shot(app, "04-fm63-me-consent-off")

        openTab("Scan", in: app)
        assertScanBlocked(in: app, "after the Me toggle went off")
        shot(app, "05-fm63-blocked-after-toggle-off")

        openTab("Me", in: app)
        setAIConsent(on: true, in: app)
        shot(app, "06-fm63-me-consent-on-again")

        // FM-62: scan the receipt from the library.
        openTab("Scan", in: app)
        let scanButton = app.buttons["scan-choose-library"]
        XCTAssertTrue(scanButton.waitForExistence(timeout: 10), "scan-choose-library missing after consent was turned on")
        XCTAssertFalse(app.descendants(matching: .any)["scan-consent-blocked"].exists, "Scan is still blocked after consent was turned on")
        scanButton.tap()
        XCTAssertFalse(
            app.descendants(matching: .any)["ai-consent-sheet"].waitForExistence(timeout: 2),
            "Consent sheet appeared again after consent was on"
        )
        let picked = pickNewestPhoto(in: app)
        XCTAssertTrue(picked, "Could not pick the newest photo in the system picker")
        shot(app, "07-fm62-after-pick")

        let haul = app.staticTexts["Weekly haul score"]
        let deadline = Date().addingTimeInterval(90)
        while !haul.exists && Date() < deadline {
            if app.buttons["scan-retake"].exists { break }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        }
        XCTAssertTrue(haul.exists, "Weekly haul score did not appear within 90 seconds")
        XCTAssertFalse(app.buttons["scan-retake"].exists, "Scan failed and offered Retake")
        shot(app, "08-fm62-results")

        let proteinRows = app.staticTexts.matching(NSPredicate(
            format: "label ENDSWITH %@ AND NOT (label CONTAINS %@)", "g protein", " g protein"
        ))
        let calRows = app.staticTexts.matching(NSPredicate(
            format: "label ENDSWITH %@ AND NOT (label CONTAINS %@)", " cal", "calories"
        ))
        let grades = app.staticTexts.matching(NSPredicate(
            format: "label IN %@", ["A", "A+", "A-", "B", "B+", "B-", "C", "C+", "C-", "D", "D+", "D-", "E", "F"]
        ))
        XCTAssertGreaterThanOrEqual(proteinRows.count, 1, "No item row shows 'g protein'")
        XCTAssertGreaterThanOrEqual(calRows.count, 1, "No item row shows 'cal'")
        XCTAssertGreaterThanOrEqual(grades.count, 1, "No grade on the results")
        if grades.count >= 1 {
            XCTAssertFalse(grades.firstMatch.label.isEmpty, "Grade is empty")
        }
        let summary = "protein rows=\(proteinRows.count) cal rows=\(calRows.count) grades=\(grades.count) grade=\(grades.firstMatch.exists ? grades.firstMatch.label : "none")"
        attachText(summary, name: "fm62-row-summary")
        print("PROMISE_ROWS \(summary)")
    }

    // MARK: - FM-64

    func testFM64PaywallDisclosure() throws {
        // Same AU catalog session the passing paywall captures use, started before launch.
        try startAustraliaCatalog()
        let app = XCUIApplication()
        // -UseLocalStoreKit is required: PremiumManager skips RevenueCat with it, so the
        // paywall reads the local StoreKit catalog instead of the live offering.
        app.launchArguments = [ReviewLaunchArgument.flag, "-UseLocalStoreKit", "-ForceLightMode"]
        app.launch()

        openUpgradePaywall(in: app)
        shot(app, "09-fm64-paywall-opened")
        let monthly = waitForPlanCard(app, id: "fitmunch_monthly", timeout: 45)
        let annual = waitForPlanCard(app, id: "fitmunch_annual", timeout: 15)
        shot(app, "10-fm64-paywall")
        XCTAssertNotNil(monthly, "paywall-plan-fitmunch_monthly missing")
        XCTAssertNotNil(annual, "paywall-plan-fitmunch_annual missing")

        let monthlyPrice = app.staticTexts["paywall-price-fitmunch_monthly"]
        let annualPrice = app.staticTexts["paywall-price-fitmunch_annual"]
        XCTAssertTrue(monthlyPrice.waitForExistence(timeout: 10), "Monthly price missing")
        XCTAssertTrue(annualPrice.waitForExistence(timeout: 10), "Annual price missing")
        if monthlyPrice.exists {
            XCTAssertTrue(monthlyPrice.label.contains("19.99"), "Monthly price is not 19.99: \(monthlyPrice.label)")
            attachText(monthlyPrice.label, name: "fm64-monthly-price")
        }
        if annualPrice.exists {
            XCTAssertTrue(annualPrice.label.contains("149.99"), "Annual price is not 149.99: \(annualPrice.label)")
            attachText(annualPrice.label, name: "fm64-annual-price")
        }

        let subscribe = app.buttons["paywall-subscribe"]
        XCTAssertTrue(subscribe.waitForExistence(timeout: 20), "paywall-subscribe missing")
        if subscribe.exists {
            XCTAssertTrue(
                subscribe.label.localizedCaseInsensitiveContains("trial"),
                "paywall-subscribe does not mention the trial: \(subscribe.label)"
            )
            attachText(subscribe.label, name: "fm64-subscribe-label")
        }
        // Trial length from the button, e.g. "Start the 14-day trial".
        let subscribeText = subscribe.exists ? subscribe.label : ""
        let trialDays = firstInt(in: subscribeText, before: "-day")
        XCTAssertNotNil(trialDays, "paywall-subscribe does not show a trial length: \(subscribeText)")

        let billing = app.descendants(matching: .any)["paywall-trial-billing"]
        XCTAssertTrue(billing.waitForExistence(timeout: 15), "paywall-trial-billing missing")
        var swipes = 0
        while billing.exists, !billing.isHittable, swipes < 5 {
            app.swipeUp()
            swipes += 1
        }
        XCTAssertTrue(billing.exists && billing.isHittable, "paywall-trial-billing is not visible before purchase")
        if billing.exists {
            let label = billing.label
            XCTAssertFalse(label.isEmpty, "paywall-trial-billing has an empty label")
            XCTAssertTrue(label.localizedCaseInsensitiveContains("billed"), "Billing row does not say billed: \(label)")
            // The charge date is the trial end day: "Day N billed".
            let chargeDay = firstInt(in: label, after: "Day ")
            XCTAssertNotNil(chargeDay, "Billing row has no charge day: \(label)")
            if let chargeDay, let trialDays {
                XCTAssertEqual(chargeDay, trialDays, "Billing day \(chargeDay) does not match the \(trialDays)-day trial: \(label)")
            }
            attachText(label, name: "fm64-trial-billing-label")
            print("PROMISE_ROWS trial-billing label=\(label)")
        }
        shot(app, "11-fm64-trial-billing")
        // No purchase is made. The app is terminated when the test ends.
    }

    // MARK: - FM-64 sandbox purchase (TODO)

    /// TODO(FM-64): sandbox purchase check. Skipped unless FM_SANDBOX_EMAIL and
    /// FM_SANDBOX_PASSWORD are set (workflow passes them as TEST_RUNNER_ env vars).
    /// Needs a run WITHOUT the local StoreKit catalog (scheme with no storeKitConfiguration,
    /// and without -UseLocalStoreKit) so the purchase sheet is the real sandbox one.
    /// Values must never be printed, attached or logged.
    func testFM64SandboxPurchaseTODO() throws {
        let env = ProcessInfo.processInfo.environment
        let email = env["FM_SANDBOX_EMAIL"] ?? ""
        let password = env["FM_SANDBOX_PASSWORD"] ?? ""
        try XCTSkipIf(email.isEmpty || password.isEmpty, "FM_SANDBOX_EMAIL / FM_SANDBOX_PASSWORD not set")
        // TODO: launch app (no -UseLocalStoreKit), open paywall, tap paywall-subscribe,
        // sign in to the sandbox account in the system purchase sheet when prompted
        // (springboard / com.apple.AuthKitUIService), confirm, then assert the Premium state.
        // Never log `email` or `password`.
        throw XCTSkip("FM-64 sandbox purchase flow not implemented yet")
    }

    // MARK: - Onboarding and sign-in

    /// Walks onboarding only if the welcome screen is actually showing.
    @discardableResult
    private func walkOnboardingIfShown(in app: XCUIApplication, timeout: TimeInterval) -> Bool {
        guard app.staticTexts["Welcome to FitMunch"].waitForExistence(timeout: timeout) else { return false }
        shot(app, "00a-onboarding-welcome")
        let next = app.buttons["onboarding-next"]
        XCTAssertTrue(next.waitForExistence(timeout: 6), "onboarding-next missing")
        next.tap()

        let email = qaCredential("QA_EMAIL")
        XCTAssertFalse(email.isEmpty, "QA_EMAIL missing from /tmp/fitmunch-qa-credentials")
        let name = app.textFields["Your Name"]
        XCTAssertTrue(name.waitForExistence(timeout: 8), "Name field missing")
        name.tap()
        name.typeText("FitMunch QA")
        let emailField = app.textFields["Email Address"]
        XCTAssertTrue(emailField.waitForExistence(timeout: 4), "Email field missing")
        _ = pasteVerified(email, into: emailField, in: app)
        dismissKeyboard(in: app)
        next.tap()

        let premium = app.descendants(matching: .any)["onboarding-plan-premium"]
        XCTAssertTrue(premium.waitForExistence(timeout: 8), "Plan step missing")
        // The premium card opens the paywall. This run only needs the free path.
        let start = app.buttons["onboarding-get-started"]
        XCTAssertTrue(start.waitForExistence(timeout: 8), "onboarding-get-started missing")
        start.tap()
        return true
    }

    private func signInQA(in app: XCUIApplication) {
        let email = qaCredential("QA_EMAIL")
        let password = qaCredential("QA_PASSWORD")
        XCTAssertFalse(email.isEmpty || password.isEmpty, "QA credentials are not in /tmp/fitmunch-qa-credentials")

        // Build 12 shows AuthView first when signed out. Wait for it (or the tabs).
        let emailField = app.textFields["auth-email"]
        let segment = app.segmentedControls.buttons["Sign In"]
        let deadline = Date().addingTimeInterval(30)
        while Date() < deadline, !emailField.exists, !segment.exists, !app.tabBars.firstMatch.exists,
              !app.staticTexts["Welcome to FitMunch"].exists {
            RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        }
        shot(app, "00-launch-state")
        if app.tabBars.firstMatch.exists { return }
        if !emailField.exists, !segment.exists {
            walkOnboardingIfShown(in: app, timeout: 2)
        }
        if segment.waitForExistence(timeout: 8), !segment.isSelected { segment.tap() }
        XCTAssertTrue(emailField.waitForExistence(timeout: 10), "auth-email missing")
        shot(app, "00b-sign-in-screen")

        let passwordField = app.secureTextFields["auth-password"]
        XCTAssertTrue(passwordField.waitForExistence(timeout: 6), "auth-password missing")
        let submit = app.buttons["auth-sign-in"]
        XCTAssertTrue(submit.waitForExistence(timeout: 6), "auth-sign-in missing")

        // Email first, then the password in its own focus. Each paste is verified.
        XCTAssertTrue(pasteVerified(email, into: emailField, in: app), "Email did not land in auth-email")
        XCTAssertTrue(pasteVerified(password, into: passwordField, in: app), "Password did not land in auth-password (field still empty)")
        shot(app, "00c-sign-in-filled")
        dismissKeyboard(in: app)

        // AuthView disables Sign In while the password is empty.
        let enabledDeadline = Date().addingTimeInterval(8)
        while !submit.isEnabled, Date() < enabledDeadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        if !submit.isEnabled { shot(app, "00d-sign-in-disabled-FAIL") }
        XCTAssertTrue(submit.isEnabled, "auth-sign-in is disabled after the fields were filled")
        submit.tap()

        // A fresh account may be shown onboarding after sign-in. Walk it only if it appears.
        let reached = waitForTabsOrOnboarding(in: app, timeout: 40)
        if !reached {
            shot(app, "00-sign-in-FAILED")
            let err = app.staticTexts["auth-error"]
            if err.exists { attachText(err.label, name: "sign-in-error-text") }
        }
        XCTAssertTrue(reached, "Sign-in did not reach the tabs")
    }

    private func waitForTabsOrOnboarding(in app: XCUIApplication, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        var walked = false
        while Date() < deadline {
            if app.tabBars.firstMatch.exists { return true }
            if !walked, app.staticTexts["Welcome to FitMunch"].exists {
                walked = true
                walkOnboardingIfShown(in: app, timeout: 2)
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        }
        return app.tabBars.firstMatch.exists
    }

    /// Puts a value into a field via the pasteboard (typeText would print it in the log),
    /// then checks the field is no longer empty. Retries with a fresh focus.
    /// Secure fields report bullets, so only non-emptiness is checked, never the value.
    private func pasteVerified(_ secret: String, into field: XCUIElement, in app: XCUIApplication) -> Bool {
        for attempt in 1...3 {
            UIPasteboard.general.string = secret
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
            field.tap()
            if !app.keyboards.firstMatch.waitForExistence(timeout: 3) { field.tap() }
            RunLoop.current.run(until: Date().addingTimeInterval(0.4))
            field.press(forDuration: 1.2)
            let paste = app.menuItems["Paste"]
            if !paste.waitForExistence(timeout: 3) {
                field.tap()
                field.press(forDuration: 1.5)
            }
            if paste.waitForExistence(timeout: 3) {
                paste.tap()
                acceptAllowPasteIfShown()
                // The paste lands asynchronously. The pasteboard is cleared only after it did.
                let landed = Date().addingTimeInterval(4)
                while !fieldHasContent(field), Date() < landed {
                    RunLoop.current.run(until: Date().addingTimeInterval(0.25))
                }
            }
            if fieldHasContent(field) {
                UIPasteboard.general.string = ""
                return true
            }
            print("PROMISE_ROWS paste attempt \(attempt) left \(field.identifier) empty")
            shot(app, "paste-retry-\(field.identifier)-\(attempt)")
        }
        UIPasteboard.general.string = ""
        return false
    }

    /// iOS asks "Allow Paste" when a process reads another app's pasteboard.
    private func acceptAllowPasteIfShown() {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allow = springboard.buttons["Allow Paste"]
        if allow.waitForExistence(timeout: 1.5) { allow.tap() }
    }

    private func fieldHasContent(_ field: XCUIElement) -> Bool {
        guard field.exists, let value = field.value as? String, !value.isEmpty else { return false }
        if let placeholder = field.placeholderValue, value == placeholder { return false }
        return !value.hasPrefix("Password (min") && value != "Email"
    }

    // MARK: - FM-64 StoreKit

    private func startAustraliaCatalog() throws {
        let url = try XCTUnwrap(
            Bundle(for: PromiseRowsUITests.self)
                .url(forResource: "FitMunchProducts", withExtension: "storekit"),
            "FitMunchProducts.storekit is not in the UI test bundle"
        )
        let created = try SKTestSession(contentsOf: url)
        created.disableDialogs = true
        created.resetToDefaultState()
        created.clearTransactions()
        created.storefront = "AUS"
        created.locale = Locale(identifier: "en_AU")
        storeKit = created
    }

    /// First integer directly after `prefix`, or directly before `suffix`.
    private func firstInt(in text: String, after prefix: String? = nil, before suffix: String? = nil) -> Int? {
        if let prefix, let r = text.range(of: prefix) {
            return Int(text[r.upperBound...].prefix { $0.isNumber })
        }
        if let suffix, let r = text.range(of: suffix) {
            return Int(String(text[..<r.lowerBound].reversed().prefix { $0.isNumber }.reversed()))
        }
        return nil
    }

    // MARK: - Consent helpers

    private func assertScanBlocked(in app: XCUIApplication, _ when: String) {
        let blocked = app.descendants(matching: .any)["scan-consent-blocked"]
        XCTAssertTrue(blocked.waitForExistence(timeout: 10), "Scan is not blocked \(when)")
        XCTAssertFalse(app.buttons["scan-choose-library"].exists, "scan-choose-library is still offered \(when)")
        XCTAssertFalse(app.buttons["scan-take-photo"].exists, "scan-take-photo is still offered \(when)")
        XCTAssertFalse(photoPickerIsShowing(in: app), "Photo picker is open \(when)")
    }

    private func setAIConsent(on: Bool, in app: XCUIApplication) {
        let toggle = app.switches["me-ai-consent"]
        _ = scrollUntilHittable([toggle], in: app)
        XCTAssertTrue(toggle.waitForExistence(timeout: 8), "me-ai-consent missing on Me")
        guard toggle.exists else { return }
        let want = on ? "1" : "0"
        if (toggle.value as? String) != want {
            // The row label takes a centre tap in a List. The switch sits at the trailing edge.
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
        }
        let deadline = Date().addingTimeInterval(6)
        while (toggle.value as? String) != want, Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        XCTAssertEqual(toggle.value as? String, want, "me-ai-consent did not turn \(on ? "on" : "off")")
    }

    // MARK: - Photo picker

    private func photoPickerIsShowing(in app: XCUIApplication) -> Bool {
        app.otherElements["PhotosPicker"].exists
            || app.navigationBars["Photos"].exists
            || app.buttons["Cancel"].exists && app.scrollViews.images.firstMatch.exists
    }

    /// iOS 26 lists the newest photo first, at the top left of the picker.
    /// The workflow adds the receipt last, so the first photo is the receipt.
    private func pickNewestPhoto(in app: XCUIApplication) -> Bool {
        let deadline = Date().addingTimeInterval(25)
        let loading = app.staticTexts.matching(NSPredicate(
            format: "label == %@ OR label == %@", "Loading...", "Loading…"
        )).firstMatch
        // Match only photo tiles, not the scan screen's image behind the picker.
        let photos = app.images.matching(NSPredicate(
            format: "identifier == %@ OR label BEGINSWITH %@", "PXGGridLayout-Info", "Photo, "
        ))
        var selected: XCUIElement?

        while Date() < deadline {
            let screen = app.frame
            let candidates = photos.allElementsBoundByIndex.filter { photo in
                guard photo.exists else { return false }
                let frame = photo.frame
                return frame.width > 40 && frame.height > 40
                    && screen.contains(CGPoint(x: frame.midX, y: frame.midY))
            }
            if let newest = candidates.min(by: { a, b in
                if abs(a.frame.minY - b.frame.minY) > 4 { return a.frame.minY < b.frame.minY }
                return a.frame.minX < b.frame.minX
            }) {
                let isLoading = loading.exists && loading.isHittable
                if !isLoading || newest.isHittable {
                    selected = newest
                    break
                }
            }
            RunLoop.current.run(until: min(deadline, Date().addingTimeInterval(0.5)))
        }

        shot(app, "06b-fm62-photo-picker")
        guard let newest = selected, newest.exists else {
            attachText(app.debugDescription, name: "06b-fm62-photo-picker")
            return false
        }
        if newest.isHittable {
            newest.tap()
        } else {
            newest.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
        // Some pickers need a second step to confirm.
        let add = app.buttons["Add"]
        if add.waitForExistence(timeout: 2) { add.tap() }
        return true
    }

    // MARK: - Small helpers

    private func dismissKeyboard(in app: XCUIApplication) {
        if app.keyboards.buttons["Return"].exists {
            app.keyboards.buttons["Return"].tap()
        } else if app.keyboards.buttons["Done"].exists {
            app.keyboards.buttons["Done"].tap()
        }
    }

    private func waitForGone(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while element.exists, Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return !element.exists
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        attachScreen(app, name: name)
        let png = XCUIScreen.main.screenshot().pngRepresentation
        let url = URL(fileURLWithPath: shotDir).appendingPathComponent("\(name).png")
        try? png.write(to: url)
    }

    private func attachText(_ text: String, name: String) {
        let attachment = XCTAttachment(string: text)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        let url = URL(fileURLWithPath: shotDir).appendingPathComponent("\(name).txt")
        try? Data(text.utf8).write(to: url)
    }
}
