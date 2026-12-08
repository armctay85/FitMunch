# EQA lock set: FitMunch iOS paywall redesign (replaces build 12). Elite QA, Sun 6 Dec 2026 AEDT.

Commit every file below UNCHANGED (sha256 in SHA256SUMS) as the round's step 0 lock-only commit, on base `main` 1e6e88d.
Open the PR on that commit so the red is recorded in CI. The builder may not edit or delete these files.

## Where each file goes
| File | Repo path | How it runs |
|---|---|---|
| eqa_ios_paywall_static.js | `eqa/eqa_ios_paywall_static.js` (recommended) or repo root | node, via the runner and workflow below. Finds the repo root itself (its own folder or the parent). Jest mode works only at the repo root, see testMatch. |
| eqa_ios_b12_paywall_ids.js | `eqa/eqa_ios_b12_paywall_ids.js` (1 Dec lock, unchanged) | via the runner, which sets EQA_REPO. Do not add it to testMatch from `eqa/`. |
| eqa_ios_paywall_run.js | same folder as the two files above | `node eqa/eqa_ios_paywall_run.js .` prints PASS/FAIL per row and OVERALL, and exits 1 on any FAIL. |
| eqa_ios_paywall_launchlog.js | same folder | Runs at scoring: `node eqa/eqa_ios_paywall_launchlog.js <app or job log> ...` on the storefront-gate and brand-shots logs (iPhone 16e and iPad Air 11-inch (M3)), twice. |
| ios-paywall-build-for-testing.yml | `.github/workflows/ios-paywall-build-for-testing.yml` | On pull_request and workflow_dispatch. Runs xcodebuild build-for-testing, then the runner. Uploads artifact `paywall-bft-<sha>` with `paywall-bft-<sha>.xcresult`, the build log and eqa-locks.txt. This is the compile check (gate Must M2). |

## testMatch
- Files under `eqa/`: add NO testMatch line. test_jest_testmatch_guard.js requires every testMatch entry to be a file at the repo root. The workflow above runs them.
- Only if you commit eqa_ios_paywall_static.js at the repo root instead: add `'**/eqa_ios_paywall_static.js',` to jest.config.js testMatch. Then `TZ=UTC npx jest --ci` runs its 16 rows. The paywall-id lock still runs via the runner.

## Rows
Static (16): O1 no offerings.current; O2 only offering(identifier: Constants.Offerings.<k>), and k must be "default"; O3 packages filtered by PaywallCatalog.selectSellableIds and products fetched by constant only; O4 the allow-list is exactly fitmunch_monthly and fitmunch_annual, with no com.fitmunch.ios.*, SubWise, ShiftPay or Weekly ids; P1 no price literals; P2 no currency literals in paywall views; L1 Terms (fitmunch.com.au/terms, the iOS Terms of Use) and Privacy links; L2 Apple auto-renew disclosure shown as paywall-renewal; R1 Restore (paywall-restore and paywall-restore-inline) and Retry stay; G1 no Weekly; H1 headline kept and can wrap; S1 a brand-shots workflow runs on iPhone 16e and iPad Air 11-inch (M3), with the AU storefront gate before capture; K1 no UI test types a credential with typeText; A1 no new or changed store-upload, publishing-tool or RevenueCat-API file (sha snapshot of 13 files on 1e6e88d), and no store or RC secrets in workflows; C1 copy auto-fails; B1 no build 11 greens.
Paywall ids (5, 1 Dec lock): PI0 to PI4. The plans container must use .accessibilityElement(children: .contain) and keep "paywall-plans"; every plan Button keeps paywall-plan-<id>.
Launch log: STOREFRONT country=AUS; plans fetched shows fitmunch_monthly 19.99 and fitmunch_annual 149.99; offering "default" only; no foreign ids; no credential echo.

## Required test updates recorded by EQA (gate Must M4; the only test edits allowed)
- test_pay_path.js:365 becomes `expect(constants).toContain('static let primary = "default"');`
- test_pay_path.js:377 becomes `expect(premium).toContain('offerings.offering(identifier: Constants.Offerings.primary)'); expect(premium).not.toMatch(/offerings\s*\.\s*current/);`
- FitMunchTests/PaywallCatalogTests.swift:13 becomes `XCTAssertEqual(Constants.Offerings.primary, "default")`

## Results (box, node v24, Sun 6 Dec 2026 ~1:13pm AEDT; logs/ holds every output)
- Red on main 1e6e88d, twice, byte-identical (logs/red-1e6e88d-run1/2.txt): 6 failing rows of 21. Static is 12 pass / 4 fail (O1 PremiumManager.swift:295, O2 Offerings "main", S1 no brand-shots workflow, K1 AuditSupport.swift:92 and FlowRecordingUITests.swift:143). Paywall ids are 3 pass / 2 fail (PI1 PaywallView.swift:199, PI2).
- Green twice on the throwaway shape /tmp/eqa-pw-green (logs/green-mutation-run1/2.txt): 16/16 and 5/5, OVERALL PASS. The shape: Offerings.primary = "default"; offering(identifier:) only; .contain on the plans container; pasteboard sign-in in place of typeText(password); PR 227 brand-shots workflow and BrandScreenCaptureUITests copied in.
- Placement: the same green result with no arguments, committed at the repo root and under eqa/.
- Mutants caught: 16 of 16 (logs/mutants-final.txt, harness logs/mutants-harness.py). Launch-log mutants: 3 of 3 (logs/launchlog-mutants.txt).
- Launch log: FAIL on the r3 USA log twice; PASS on the AU CI log uitest-45471841689 twice.
- Existing CI checks, on the green shape with this workflow and the PR 227 brand-shots workflow added, Jest 29 (logs/jest-ci-guard-*.txt): test_eqa_ios_ci_evidence.js and test_jest_testmatch_guard.js pass. Root placement with the testMatch line: 3 suites, 33 tests passed. eqa/ placement: 2 suites, 17 tests passed.
- The b12 static rows IS-O1a to IS-O1d also pass on the green shape.
- Not run on the box (no iOS toolchain): xcodebuild and the simulator. EQA reads the paywall-bft xcresult and the device logs at scoring.
