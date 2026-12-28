import XCTest

/// Check-only run for the build 12 promise rows FM-62, FM-63 and FM-64.
/// Real XCTAssert checks. Screenshots go to the xcresult and to
/// /tmp/fitmunch-promise-rows/. Nothing here purchases anything.
final class PromiseRowsUITests: XCTestCase {
    private let shotDir = "/tmp/fitmunch-promise-rows"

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

        walkOnboarding(in: app)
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
        let app = XCUIApplication()
        app.launchArguments = ["-ReviewGuards", "-UseLocalStoreKit", "-ForceLightMode"]
        app.launch()

        openUpgradePaywall(in: app)
        let monthly = waitForPlanCard(app, id: "fitmunch_monthly", timeout: 45)
        let annual = waitForPlanCard(app, id: "fitmunch_annual", timeout: 15)
        XCTAssertNotNil(monthly, "paywall-plan-fitmunch_monthly missing")
        XCTAssertNotNil(annual, "paywall-plan-fitmunch_annual missing")
        shot(app, "10-fm64-paywall")

        let subscribe = app.buttons["paywall-subscribe"]
        XCTAssertTrue(subscribe.waitForExistence(timeout: 20), "paywall-subscribe missing")
        if subscribe.exists {
            XCTAssertTrue(
                subscribe.label.localizedCaseInsensitiveContains("trial"),
                "paywall-subscribe does not mention the trial: \(subscribe.label)"
            )
            attachText(subscribe.label, name: "fm64-subscribe-label")
        }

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
            attachText(label, name: "fm64-trial-billing-label")
            print("PROMISE_ROWS trial-billing label=\(label)")
        }
        shot(app, "11-fm64-trial-billing")
        // No purchase is made. The app is terminated when the test ends.
    }

    // MARK: - Onboarding and sign-in

    private func walkOnboarding(in app: XCUIApplication) {
        guard app.staticTexts["Welcome to FitMunch"].waitForExistence(timeout: 25) else {
            XCTFail("Onboarding welcome did not appear on a fresh install")
            return
        }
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
        pasteSecret(email, into: emailField, in: app)
        dismissKeyboard(in: app)
        next.tap()

        let premium = app.descendants(matching: .any)["onboarding-plan-premium"]
        XCTAssertTrue(premium.waitForExistence(timeout: 8), "Plan step missing")
        // The premium card opens the paywall. This run only needs the free path.
        let start = app.buttons["onboarding-get-started"]
        XCTAssertTrue(start.waitForExistence(timeout: 8), "onboarding-get-started missing")
        start.tap()
    }

    private func signInQA(in app: XCUIApplication) {
        let email = qaCredential("QA_EMAIL")
        let password = qaCredential("QA_PASSWORD")
        XCTAssertFalse(email.isEmpty || password.isEmpty, "QA credentials are not in /tmp/fitmunch-qa-credentials")
        let segment = app.segmentedControls.buttons["Sign In"]
        if segment.waitForExistence(timeout: 12) {
            segment.tap()
        } else {
            let signInButton = app.buttons["Sign In"]
            XCTAssertTrue(signInButton.waitForExistence(timeout: 8), "Sign In did not appear")
            signInButton.tap()
        }
        if !app.buttons["auth-sign-in"].waitForExistence(timeout: 2) {
            let signInButton = app.buttons["Sign In"]
            if signInButton.exists { signInButton.tap() }
        }
        let emailField = app.textFields["auth-email"]
        XCTAssertTrue(emailField.waitForExistence(timeout: 8), "auth-email missing")
        pasteSecret(email, into: emailField, in: app)
        let passwordField = app.secureTextFields["auth-password"]
        XCTAssertTrue(passwordField.waitForExistence(timeout: 4), "auth-password missing")
        pasteSecret(password, into: passwordField, in: app)
        dismissKeyboard(in: app)
        let submit = app.buttons["auth-sign-in"]
        XCTAssertTrue(submit.waitForExistence(timeout: 4), "auth-sign-in missing")
        submit.tap()
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 40), "Sign-in did not reach the tabs")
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

    /// PHPicker lists Recents with the newest photo last. The workflow adds the
    /// receipt last, so the lowest image in the grid is the newest one.
    private func pickNewestPhoto(in app: XCUIApplication) -> Bool {
        let anyImage = app.scrollViews.images.firstMatch
        guard anyImage.waitForExistence(timeout: 20) else { return false }
        RunLoop.current.run(until: Date().addingTimeInterval(1.5))
        shot(app, "06b-fm62-photo-picker")
        let images = app.scrollViews.images.allElementsBoundByIndex.filter {
            $0.exists && $0.isHittable && $0.frame.width > 40 && $0.frame.height > 40
        }
        guard let newest = images.max(by: { a, b in
            if abs(a.frame.minY - b.frame.minY) > 4 { return a.frame.minY < b.frame.minY }
            return a.frame.minX < b.frame.minX
        }) else { return false }
        newest.tap()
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
