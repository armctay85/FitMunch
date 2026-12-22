import UIKit
import XCTest

/// Rendered proof for Build 13 on iPhone and iPad. Launches the Debug-only
/// `-Build13Proof` mode (see Build13ProofLaunch.swift): a signed-in local
/// persona and a seeded 7-day plan with ingredients. Plan uses its normal
/// scroll layout, not the store-screenshot layout. No network is used.
///
/// Screenshots are attached (keepAlways) and written to
/// /tmp/fitmunch-build13-proof/<device>/ and to SCREENSHOT_DIR if set.
final class Build13ProofUITests: XCTestCase {
    private var app: XCUIApplication!

    private enum Flag {
        static let proof = "-Build13Proof"
        static let fallback = "-Build13ProofFallback"
        static let reset = "-Build13ProofReset"
    }

    private var device: String {
        UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
    }

    override func setUpWithError() throws {
        continueAfterFailure = false
        addUIInterruptionMonitor(withDescription: "System alerts") { alert in
            for title in ["Don’t Allow", "Don't Allow", "Not Now", "Allow", "OK"] {
                let button = alert.buttons[title]
                if button.exists {
                    button.tap()
                    return true
                }
            }
            return false
        }
    }

    // MARK: - (a) ingredients and (b) shopping ticks, with relaunch

    func testPlanIngredientsAndShoppingTicksSurviveRelaunch() throws {
        launch(flags: [Flag.proof, Flag.reset])
        openPlan()

        // (a) per-meal ingredients with quantities
        // The Plan view auto-scrolls to Monday dinner, so go to the top first.
        // Monday breakfast's disclosure is the first in tree order.
        scrollToTop(planScroll())
        let first = ingredientsDisclosure()
        XCTAssertTrue(scrollTo(first, in: planScroll(), startDirection: .towardStart), "Ingredients disclosure never became visible")
        XCTAssertFalse(app.staticTexts["plan-ingredients-empty"].exists, "A seeded meal says it has no ingredients")
        let line = app.staticTexts["Greek yoghurt · 200g"].firstMatch
        // Tap the container first. If that does not expand, tap the label text,
        // then the button. Each attempt only runs if the line is still hidden.
        let attempts: [XCUIElement] = [
            first,
            app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Ingredients (")).firstMatch,
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Ingredients (")).firstMatch,
        ]
        for target in attempts where !line.exists {
            if target.exists && target.isHittable { target.tap() }
            if line.waitForExistence(timeout: 3) { break }
        }
        XCTAssertTrue(line.exists, "Expanded ingredients do not show a quantity")
        _ = scrollTo(line, in: planScroll(), startDirection: .towardEnd)
        savePNG(named: "a-plan-ingredients-quantities")

        // (b) shopping list ticks
        let item0 = app.buttons["plan-shopping-item-0"]
        XCTAssertTrue(scrollTo(item0, in: planScroll()), "Shopping list item 0 never became visible")
        XCTAssertEqual(item0.value as? String, "Not ticked", "Ticks leaked in from another plan")
        for index in 0..<3 {
            let item = app.buttons["plan-shopping-item-\(index)"]
            XCTAssertTrue(scrollTo(item, in: planScroll()), "Shopping item \(index) not reachable")
            item.tap()
            XCTAssertTrue(waitForValue(item, equals: "Ticked"), "Shopping item \(index) did not tick")
        }
        _ = scrollTo(item0, in: planScroll())
        savePNG(named: "b-shopping-list-ticked")

        relaunch(flags: [Flag.proof])
        openPlan()
        for index in 0..<3 {
            let item = app.buttons["plan-shopping-item-\(index)"]
            XCTAssertTrue(scrollTo(item, in: planScroll()), "Shopping item \(index) missing after relaunch")
            XCTAssertTrue(waitForValue(item, equals: "Ticked"), "Shopping item \(index) lost its tick after relaunch")
        }
        _ = scrollTo(item0, in: planScroll())
        savePNG(named: "b-shopping-list-ticked-after-relaunch")
    }

    // MARK: - (c) customise, save, restore, undo

    func testCustomiseSaveRestoreAndUndo() throws {
        launch(flags: [Flag.proof, Flag.reset])
        openPlan()
        // The view parks at Monday dinner on appear; the Customise card is above.
        scrollToTop(planScroll())

        let repeatButton = app.buttons["plan-repeat-day"]
        XCTAssertTrue(scrollTo(repeatButton, in: planScroll(), startDirection: .towardStart), "Repeat control never became visible")
        savePNG(named: "c-customise-card")

        // Repeat, then undo so two different dinners remain for Alternate.
        repeatButton.tap()
        let status = app.staticTexts["plan-edit-status"]
        XCTAssertTrue(waitForLabel(status, contains: "Not saved yet"), "Repeat did not say the week is unsaved")
        _ = scrollTo(status, in: planScroll(), startDirection: .towardStart)
        savePNG(named: "c-after-repeat")

        let undo = app.buttons["plan-undo"]
        XCTAssertTrue(scrollTo(undo, in: planScroll(), startDirection: .towardStart), "Undo is missing after Repeat")
        undo.tap()
        XCTAssertTrue(waitForLabel(status, contains: "undone"), "Undo did not report")

        // Alternate the first two different dinners.
        let altOpen = app.buttons["plan-alt-open"]
        XCTAssertTrue(scrollTo(altOpen, in: planScroll(), startDirection: .towardStart), "Alternate control missing")
        altOpen.tap()
        let apply = app.buttons["plan-alt-apply"]
        XCTAssertTrue(scrollTo(apply, in: planScroll(), startDirection: .towardStart), "Alternate apply button missing")
        savePNG(named: "c-alternate-panel")
        apply.tap()
        XCTAssertTrue(waitForLabel(status, contains: "Dinners alternate"), "Alternate did not apply")
        XCTAssertTrue(waitForLabel(status, contains: "Not saved yet"), "Alternate did not say the week is unsaved")
        _ = scrollTo(status, in: planScroll(), startDirection: .towardStart)
        savePNG(named: "c-after-alternate")

        // Save week.
        let save = app.buttons["plan-save-week"]
        XCTAssertTrue(scrollTo(save, in: planScroll(), startDirection: .towardStart), "Save week button is missing after an edit")
        save.tap()
        XCTAssertTrue(waitForLabelNot(status, contains: "Not saved yet"), "Status still says Not saved yet after Save week")
        XCTAssertTrue(waitForLabel(status, contains: "Saved"), "Status does not confirm the save: \(status.label)")
        XCTAssertFalse(app.buttons["plan-save-week"].exists, "Save week is still offered with nothing unsaved")
        _ = scrollTo(status, in: planScroll(), startDirection: .towardStart)
        savePNG(named: "c-after-save")

        // Undo still works after Save week, and says the week now differs.
        XCTAssertTrue(scrollTo(undo, in: planScroll(), startDirection: .towardStart), "Undo is missing after Save week")
        undo.tap()
        XCTAssertTrue(waitForLabel(status, contains: "Not saved yet"), "Undo after save did not say the week differs from the saved one")
        XCTAssertTrue(app.buttons["plan-save-week"].waitForExistence(timeout: 4), "Save week did not return after Undo")
        _ = scrollTo(status, in: planScroll(), startDirection: .towardStart)
        savePNG(named: "c-undo-after-save")

        // Relaunch without reset: the saved edited week comes back.
        relaunch(flags: [Flag.proof])
        openPlan()
        let wednesday = app.staticTexts["plan-dinner-Wednesday"]
        XCTAssertTrue(scrollTo(wednesday, in: planScroll()), "Wednesday dinner missing after relaunch")
        XCTAssertEqual(wednesday.label, "Salmon, potatoes, greens", "Restored week is not the saved alternating week")
        let thursday = app.staticTexts["plan-dinner-Thursday"]
        XCTAssertTrue(scrollTo(thursday, in: planScroll()), "Thursday dinner missing after relaunch")
        XCTAssertEqual(thursday.label, "Beef mince and rice", "Restored week is not the saved alternating week")
        let restoredStatus = app.staticTexts["plan-edit-status"]
        XCTAssertTrue(scrollTo(restoredStatus, in: planScroll(), startDirection: .towardStart), "Status line missing after relaunch")
        XCTAssertFalse(restoredStatus.label.contains("Not saved yet"), "Restored week claims to be unsaved")
        XCTAssertFalse(app.buttons["plan-save-week"].exists, "Restored week offers Save week")
        savePNG(named: "c-saved-week-restored")

        // Edit, then undo back to the saved week: no "Not saved yet".
        let again = app.buttons["plan-repeat-day"]
        XCTAssertTrue(scrollTo(again, in: planScroll(), startDirection: .towardStart), "Repeat control missing after relaunch")
        again.tap()
        XCTAssertTrue(waitForLabel(app.staticTexts["plan-edit-status"], contains: "Not saved yet"))
        let undoAgain = app.buttons["plan-undo"]
        XCTAssertTrue(scrollTo(undoAgain, in: planScroll(), startDirection: .towardStart), "Undo is missing after the second Repeat")
        undoAgain.tap()
        let finalStatus = app.staticTexts["plan-edit-status"]
        XCTAssertTrue(waitForLabel(finalStatus, contains: "undone"), "Undo did not report")
        XCTAssertFalse(finalStatus.label.contains("Not saved yet"), "Undo back to the saved week still says Not saved yet")
        _ = scrollTo(finalStatus, in: planScroll(), startDirection: .towardStart)
        savePNG(named: "c-undo-to-saved-week")
    }

    // MARK: - (d) fallback banner

    func testFallbackBanner() throws {
        launch(flags: [Flag.proof, Flag.fallback, Flag.reset])
        openPlan()
        let notice = app.descendants(matching: .any)["plan-notice"].firstMatch
        XCTAssertTrue(notice.waitForExistence(timeout: 10), "Fallback banner is missing")
        XCTAssertTrue(scrollTo(notice, in: planScroll()), "Fallback banner never became visible")
        XCTAssertTrue(notice.label.localizedCaseInsensitiveContains("food database"), "Banner does not say the week is from the food database: \(notice.label)")
        savePNG(named: "d-fallback-banner")
    }

    // MARK: - (e) Home daily targets

    func testHomeDailyTargets() throws {
        launch(flags: [Flag.proof, Flag.reset])
        let bar = app.tabBars.firstMatch
        XCTAssertTrue(bar.waitForExistence(timeout: 25), "Tab bar never appeared")
        bar.buttons["Today"].tap()
        let homeScroll = app.scrollViews.containing(.button, identifier: "today-set-targets").firstMatch
        let entry = app.buttons["today-set-targets"]
        XCTAssertTrue(entry.waitForExistence(timeout: 15), "Set targets entry is missing on Home")
        XCTAssertTrue(scrollTo(entry, in: homeScroll), "Set targets entry never became visible")
        XCTAssertEqual(entry.label, "Set targets", "Reset launch should start without saved targets")
        savePNG(named: "e-home-before-targets")

        entry.tap()
        let sheet = app.descendants(matching: .any)["targets-sheet"].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "Daily targets sheet did not open")
        savePNG(named: "e-targets-sheet")

        fill("targets-age", with: "30")
        fill("targets-height", with: "175")
        fill("targets-weight", with: "75")
        let save = app.buttons["targets-save"]
        let sheetForms = [sheet.collectionViews.firstMatch, sheet.tables.firstMatch, sheet.scrollViews.firstMatch,
                          app.collectionViews.firstMatch, app.tables.firstMatch]
        let form = sheetForms.first(where: { $0.exists }) ?? sheet
        // Dismiss the keyboard so it never covers Save.
        // Tap the keyboard's Done button. Never swipe the sheet: a swipe down
        // at the top can drag or dismiss the sheet itself.
        if app.keyboards.firstMatch.exists {
            let done = app.buttons["targets-keyboard-done"]
            if done.waitForExistence(timeout: 4) { done.tap() }
            _ = app.keyboards.firstMatch.waitForNonExistence(timeout: 4)
        }
        XCTAssertTrue(scrollTo(save, in: form), "Save targets never became visible")
        savePNG(named: "e-targets-sheet-filled")
        XCTAssertTrue(save.isEnabled, "Save targets is disabled with valid details")
        save.tap()

        XCTAssertTrue(sheet.waitForNonExistence(timeout: 10), "Targets sheet did not close after Save targets")
        let rings = app.descendants(matching: .any)["today-rings"].firstMatch
        XCTAssertTrue(rings.waitForExistence(timeout: 10), "Home rings are missing after Save targets")
        let edit = app.buttons["today-set-targets"]
        XCTAssertTrue(waitForLabel(edit, contains: "Edit targets"), "Home still says Set targets after Save targets")
        _ = scrollTo(rings, in: homeScroll)
        savePNG(named: "e-home-rings-after-targets")
    }

    // MARK: - Helpers

    /// The first hittable ingredients disclosure, whatever element type SwiftUI
    /// exposes it as. Falls back to the "plan-ingredients" identifier.
    /// Monday breakfast's disclosure: the first in tree order (a plain VStack,
    /// so it exists even when the view has auto-scrolled down to Monday dinner).
    private func ingredientsDisclosure() -> XCUIElement {
        let byLabel = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH %@", "Ingredients ("))
        if byLabel.firstMatch.waitForExistence(timeout: 6) { return byLabel.element(boundBy: 0) }
        let byId = app.descendants(matching: .any).matching(identifier: "plan-ingredients")
        return byId.firstMatch
    }

    private func launch(flags: [String]) {
        app = XCUIApplication()
        app.launchArguments = flags + [
            "-ForceLightMode",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL",
        ]
        app.launch()
    }

    /// Terminates and starts again with the given flags. Reset is never passed
    /// here, so whatever was saved or ticked must come back from disk.
    private func relaunch(flags: [String]) {
        app.terminate()
        launch(flags: flags)
    }

    private func openPlan() {
        let bar = app.tabBars.firstMatch
        XCTAssertTrue(bar.waitForExistence(timeout: 25), "Tab bar never appeared. Proof sign-in did not work.")
        let tab = bar.buttons["Plan"]
        XCTAssertTrue(tab.waitForExistence(timeout: 8), "Plan tab missing")
        tab.tap()
        let preview = app.staticTexts["plan-preview"]
        XCTAssertTrue(preview.waitForExistence(timeout: 20), "Seeded proof plan never appeared")
        XCTAssertEqual(preview.label, "Build 13 proof week")
        XCTAssertFalse(app.staticTexts["plan-empty"].exists)
    }

    private func planScroll() -> XCUIElement {
        let scoped = app.scrollViews.containing(.staticText, identifier: "plan-preview").firstMatch
        return scoped.exists ? scoped : app.scrollViews.firstMatch
    }

    /// Which way the content should travel first. `.towardStart` reveals content
    /// above (finger drags down), `.towardEnd` reveals content below.
    private enum ScrollDirection {
        case towardStart
        case towardEnd
        var reversed: ScrollDirection { self == .towardStart ? .towardEnd : .towardStart }
    }

    /// Visible means it exists, is hittable (so a tap lands) and its frame
    /// overlaps the container. A frame alone is never trusted: an element
    /// scrolled out of a SwiftUI ScrollView can still report a stale frame.
    private func isVisible(_ element: XCUIElement, in container: XCUIElement) -> Bool {
        guard element.exists, container.exists, element.isHittable else { return false }
        let f = element.frame
        return f.height > 0 && f.intersects(container.frame)
    }

    /// One short controlled drag. Slow press then drag, about 40 percent of the
    /// container height, so a small element cannot be jumped over.
    private func drag(_ container: XCUIElement, _ direction: ScrollDirection) {
        let from: CGFloat = direction == .towardEnd ? 0.75 : 0.35
        let to: CGFloat = direction == .towardEnd ? 0.35 : 0.75
        let start = container.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: from))
        let end = container.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: to))
        start.press(forDuration: 0.05, thenDragTo: end)
    }

    /// What the container currently looks like, to tell whether a drag moved it.
    private func fingerprint(_ container: XCUIElement) -> Data {
        container.screenshot().pngRepresentation
    }

    /// Drags until the element is visible and hittable. Keeps ONE direction,
    /// reverses at most once (when a drag changes nothing, or at half the
    /// budget), and stops at a hard cap so a test cannot run for minutes.
    @discardableResult
    private func scrollTo(
        _ element: XCUIElement,
        in container: XCUIElement,
        startDirection: ScrollDirection = .towardEnd,
        maxSwipes: Int = 24
    ) -> Bool {
        guard container.waitForExistence(timeout: 10) else { return false }
        var direction = startDirection
        var reversed = false
        for step in 0..<maxSwipes {
            if isVisible(element, in: container) { return true }
            let before = fingerprint(container)
            drag(container, direction)
            let moved = fingerprint(container) != before
            if !moved || (!reversed && step + 1 >= maxSwipes / 2) {
                if reversed && !moved { break } // both ends reached
                if !reversed {
                    reversed = true
                    direction = direction.reversed
                }
            }
        }
        return isVisible(element, in: container)
    }

    /// Drags toward the top until the content stops moving. Capped.
    private func scrollToTop(_ container: XCUIElement, maxSwipes: Int = 12) {
        guard container.waitForExistence(timeout: 10) else { return }
        for _ in 0..<maxSwipes {
            let before = fingerprint(container)
            drag(container, .towardStart)
            if fingerprint(container) == before { return }
        }
    }

    private func fill(_ identifier: String, with text: String) {
        let field = app.textFields[identifier]
        XCTAssertTrue(field.waitForExistence(timeout: 6), "\(identifier) is missing")
        if !field.isHittable {
            app.collectionViews.firstMatch.swipeUp(velocity: .slow)
        }
        field.tap()
        field.typeText(text)
    }

    private func waitForLabel(_ element: XCUIElement, contains text: String, timeout: TimeInterval = 8) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if element.exists, element.label.contains(text) { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        return element.exists && element.label.contains(text)
    }

    private func waitForLabelNot(_ element: XCUIElement, contains text: String, timeout: TimeInterval = 8) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if element.exists, !element.label.contains(text) { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        return element.exists && !element.label.contains(text)
    }

    private func waitForValue(_ element: XCUIElement, equals text: String, timeout: TimeInterval = 6) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if (element.value as? String) == text { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        return (element.value as? String) == text
    }

    private func savePNG(named name: String) {
        let screenshot = XCUIScreen.main.screenshot()
        let file = "\(device)-\(name)"
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = file
        attachment.lifetime = .keepAlways
        add(attachment)

        let dirs = [
            "/tmp/fitmunch-build13-proof/\(device)",
            ProcessInfo.processInfo.environment["SCREENSHOT_DIR"],
        ].compactMap { $0 }.filter { !$0.isEmpty }

        for dir in dirs {
            let folder = URL(fileURLWithPath: dir, isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                let url = folder.appendingPathComponent("\(file).png")
                try screenshot.pngRepresentation.write(to: url)
                print("Wrote \(url.path)")
            } catch {
                XCTFail("Failed to write \(file).png to \(dir): \(error)")
            }
        }
    }
}
