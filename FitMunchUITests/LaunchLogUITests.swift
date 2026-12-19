import StoreKitTest
import XCTest

/// One fresh launch that reaches the paywall. The CI job records the
/// RevenueCat and FitMunch logs around this test. AU catalog prices have to
/// load. A US storefront or a price other than 19.99 / 149.99 fails this test
/// as soon as the labels are on screen, inside two minutes.
final class LaunchLogUITests: XCTestCase {
    private var storeKit: SKTestSession?

    override func setUpWithError() throws {
        continueAfterFailure = false
        let url = try XCTUnwrap(
            Bundle(for: LaunchLogUITests.self)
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

    override func tearDownWithError() throws {
        storeKit = nil
    }

    func testLaunchReachesPaywallOffering() throws {
        let app = XCUIApplication()
        app.launchArguments = [ReviewLaunchArgument.flag]
        app.launch()
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 25), "Launch had no tabs")
        openUpgradePaywall(in: app)
        let headline = app.staticTexts["paywall-headline"]
        XCTAssertTrue(headline.waitForExistence(timeout: 15), "Paywall did not appear")
        let annual = app.staticTexts["paywall-price-fitmunch_annual"]
        let monthly = app.staticTexts["paywall-price-fitmunch_monthly"]
        let deadline = Date().addingTimeInterval(45)
        var swipes = 0
        while Date() < deadline {
            if swipes < 4 {
                app.swipeUp()
                swipes += 1
            }
            let annualText = annual.exists ? annual.label : ""
            let monthlyText = monthly.exists ? monthly.label : ""
            if annualText.contains("149.99") && monthlyText.contains("19.99") {
                break
            }
            let annualWrong = annualText.range(of: "[0-9]", options: .regularExpression) != nil
                && !annualText.contains("149.99")
            let monthlyWrong = monthlyText.range(of: "[0-9]", options: .regularExpression) != nil
                && !monthlyText.contains("19.99")
            if annualWrong || monthlyWrong {
                break
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.3))
        }
        let monthlyLabel = monthly.exists ? monthly.label : "missing"
        let annualLabel = annual.exists ? annual.label : "missing"
        XCTAssertTrue(monthlyLabel.contains("19.99"), "Monthly price is not 19.99. \(monthlyLabel)")
        XCTAssertTrue(annualLabel.contains("149.99"), "Annual price is not 149.99. \(annualLabel)")
        RunLoop.current.run(until: Date().addingTimeInterval(2))
    }
}
