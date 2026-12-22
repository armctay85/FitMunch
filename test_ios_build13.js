'use strict';
// iOS Build 13 static checks: brand mark, build number, Plan parity, rings,
// daily targets, and RevenueCat offerings. offerings.current is deliberately
// NOT read (locked rule PW-O1). Reads files only, no new dependencies.
const fs = require('fs');
const path = require('path');

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');

const FILES_CHANGED = [
  'FitMunch/Views/MealPlanView.swift',
  'FitMunch/Views/HomeView.swift',
  'FitMunch/Views/SettingsView.swift',
  'FitMunch/Views/AuthView.swift',
  'FitMunch/Views/OnboardingView.swift',
  'FitMunch/ViewModels/HomeViewModel.swift',
  'FitMunch/Utilities/PremiumManager.swift',
  'FitMunch/Utilities/Constants.swift',
  'FitMunch/Networking/APIClient.swift',
];

describe('iOS build 13: app icon', () => {
  const png = fs.readFileSync(
    path.join(__dirname, 'FitMunch/Resources/Assets.xcassets/AppIcon.appiconset/AppIcon.png')
  );

  it('is a PNG', () => {
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(png.subarray(12, 16).toString('ascii')).toBe('IHDR');
  });

  it('is exactly 1024x1024', () => {
    expect(png.readUInt32BE(16)).toBe(1024);
    expect(png.readUInt32BE(20)).toBe(1024);
  });

  it('is RGB colour type 2, so no alpha channel', () => {
    expect(png[24]).toBe(8);
    expect(png[25]).toBe(2);
  });
});

describe('iOS build 13: build number and archive checks', () => {
  it('project.yml is build 13', () => {
    expect(read('project.yml')).toMatch(/CURRENT_PROJECT_VERSION:\s*"13"/);
  });

  it('the archive workflow still asserts REVENUECAT_API_KEY', () => {
    const archive = read('.github/workflows/ios-archive.yml');
    expect(archive).toContain("Print :REVENUECAT_API_KEY");
    expect(archive).toContain('Refusing to export: unexpected REVENUECAT_API_KEY in archived Info.plist');
    expect(archive).toMatch(/CURRENT_PROJECT_VERSION=13\s*\\/);
    expect(archive).toMatch(/expected 13/);
  });
});

describe('iOS build 13: no em or en dashes in changed Swift', () => {
  for (const file of FILES_CHANGED) {
    it(file, () => {
      const text = read(file);
      const dashes = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']');
      expect(text).not.toMatch(dashes);
    });
  }
});

describe('iOS build 13: brand mark', () => {
  it('Auth and Onboarding use the FM mark, not a system symbol', () => {
    expect(read('FitMunch/Views/AuthView.swift')).not.toContain('Image(systemName: "leaf.circle.fill")');
    expect(read('FitMunch/Views/AuthView.swift')).toContain('Image("LaunchLogo")');
    expect(read('FitMunch/Views/OnboardingView.swift')).not.toContain('fork.knife.circle.fill');
    expect(read('FitMunch/Views/OnboardingView.swift')).toContain('Image("LaunchLogo")');
  });

  it('Settings shows the dark tile directly, with the same identifier', () => {
    const settings = read('FitMunch/Views/SettingsView.swift');
    expect(settings).not.toContain('Circle().fill(Theme.brandGreenSoft)');
    expect(settings).toContain('me-avatar-mark');
  });
});

describe('iOS build 13: Plan parity', () => {
  const plan = read('FitMunch/Views/MealPlanView.swift');
  const api = read('FitMunch/Networking/APIClient.swift');

  it('decodes and shows the notice, source and ingredients', () => {
    expect(api).toContain('let notice: String?');
    expect(api).toContain('let source: String?');
    expect(api).toContain('ingredients');
    expect(plan).toContain('notice');
    expect(plan).toContain('ingredients');
    expect(plan).toContain('plan-notice');
  });

  it('has the shopping list and customise controls with identifiers', () => {
    for (const id of [
      'plan-shopping-list',
      'plan-shopping-item-',
      'plan-repeat-day',
      'plan-alt-open',
      'plan-alt-apply',
      'plan-undo',
    ]) {
      expect(plan).toContain(id);
    }
    expect(plan).toContain('Repeat this day all week');
    expect(plan).toContain('Alternate two dinners');
    expect(plan).toContain('Alternate these two dinners');
    expect(plan).toContain('Undo last change');
    expect(plan).toContain('Clear ticks');
    expect(plan).toContain('Not saved yet.');
  });

  it('does not hash the shopping key with Swift hashValue', () => {
    expect(plan).not.toMatch(/\.hashValue/);
  });
});

describe('iOS build 13: Home rings and named offering (PW-O1)', () => {
  it('rings read the user goal, not DefaultGoals directly', () => {
    const home = read('FitMunch/Views/HomeView.swift');
    expect(home).not.toContain('Constants.DefaultGoals');
    expect(home).toContain('viewModel.goal(for: .calories)');
    const vm = read('FitMunch/ViewModels/HomeViewModel.swift');
    expect(vm).toContain('Constants.DefaultGoals');
    expect(vm).toContain('dailyCalorieGoal');
  });

  it('PremiumManager looks up the named offering and never reads offerings.current', () => {
    const pm = read('FitMunch/Utilities/PremiumManager.swift');
    expect(pm).toContain('offerings.offering(identifier: Constants.Offerings.primary)');
    expect(pm).not.toMatch(/offerings\s*\.\s*current/);
  });
});

describe('iOS build 13: daily targets', () => {
  const consts = read('FitMunch/Utilities/Constants.swift');
  const settings = read('FitMunch/Views/SettingsView.swift');
  const home = read('FitMunch/Views/HomeView.swift');
  const keys = ['dailyCalorieGoal', 'dailyProteinGoal', 'dailyCarbGoal', 'dailyFatGoal'];

  it('has the sheet with its identifiers and the Home entry point', () => {
    expect(settings).toContain('struct DailyTargetsSheet');
    expect(settings).toContain('Set your daily targets');
    for (const id of ['targets-sheet', 'targets-save', 'targets-reset', 'targets-age', 'targets-height', 'targets-weight']) {
      expect(settings).toContain(id);
    }
    expect(home).toContain('today-set-targets');
    expect(home).toContain('DailyTargetsSheet()');
  });

  it('writes the four UserDefaults keys on save, removes them on reset, and Home observes them', () => {
    for (const k of keys) {
      expect(consts).toContain('defaults.set(result.');
      expect(consts).toContain('forKey: Constants.UserDefaultsKeys.' + k);
      expect(consts).toContain('defaults.removeObject(forKey: Constants.UserDefaultsKeys.' + k + ')');
      expect(home).toContain('@AppStorage(Constants.UserDefaultsKeys.' + k + ')');
    }
  });

  it('maths constants match public/js/fm-targets.js', () => {
    const web = require('./public/js/fm-targets.js');
    expect(Object.values(web.ACTIVITY)).toEqual([1.2, 1.375, 1.55, 1.725, 1.9]);
    expect(Object.values(web.GOALS).map((g) => g.adjust)).toEqual([-0.2, 0, 0, 0.1]);
    expect(Object.values(web.GOALS).map((g) => g.proteinPerKg)).toEqual([2.0, 1.6, 1.6, 2.0]);
    for (const m of ['1.2', '1.375', '1.55', '1.725', '1.9']) {
      expect(consts).toContain('return ' + m + '\n');
    }
    expect(consts).toContain('case .loseWeight: return -0.20');
    expect(consts).toContain('case .muscleGain: return 0.10');
    expect(consts).toContain('case .loseWeight: return 2.0');
    expect(consts).toContain('case .muscleGain: return 2.0');
    expect(consts).toContain('case .maintain: return 1.6');
    expect(consts).toContain('case .generalFitness: return 1.6');
    expect(consts).toContain('fatShare: Double = 0.25');
    expect(consts).toContain('ceilingKcal: Double = 4500');
    expect(consts).toContain('case .male: return 1500');
    expect(consts).toContain('case .female: return 1200');
    expect(consts).toContain('case .other: return 1350');
  });
});

describe('iOS build 13: save week (M2)', () => {
  const plan = read('FitMunch/Views/MealPlanView.swift');
  const store = read('FitMunch/Utilities/SavedWeekStore.swift');
  const api = read('FitMunch/Networking/APIClient.swift');

  it('has a Save week button with its identifier and a 44pt, 14pt+ style', () => {
    expect(plan).toContain('Save week');
    expect(plan).toContain('plan-save-week');
    expect(plan).toContain('plan-edit-status');
    expect(plan).toContain('plan-undo');
    expect(plan).toMatch(/minHeight: 44/);
    expect(plan).toContain('.font(.subheadline.weight(.semibold))');
  });

  it('the saved week store writes and reads UserDefaults scoped by user', () => {
    expect(store).toContain('defaults.set(data, forKey: storageKey(userId: userId))');
    expect(store).toContain('defaults.data(forKey: storageKey(userId: userId))');
    expect(store).toContain('keyPrefix + scope(userId)');
    expect(store).toContain('"local"');
    expect(plan).toContain('SavedWeekStore.save(');
    expect(plan).toContain('SavedWeekStore.load(userId: auth.user?.id)');
  });

  it('restores the saved week on appear and keeps it until the user saves again', () => {
    expect(plan).toMatch(/\.onAppear \{[\s\S]*restoreSavedWeek\(\)/);
    expect(plan).not.toContain('SavedWeekStore.clear');
  });

  it('syncs like the web: POST /meal-plans first, PUT the same row after, POST again on not found', () => {
    expect(plan).toContain('"/meal-plans"');
    expect(plan).toContain('"/meal-plans/\\(rowId)"');
    expect(plan).toContain('method: "POST"');
    expect(plan).toContain('method: "PUT"');
    expect(plan).toContain('not found');
    expect(plan).toContain('KeychainStore.token != nil');
    expect(plan).toContain('NetworkMonitor.shared.isOnline');
    expect(store).toContain('"goalType"');
    expect(store).toContain('"totalCalories"');
    expect(store).toContain('"totalProtein"');
    expect(store).toContain('"meals"');
    expect(store).toContain('"userEdited"');
    expect(plan).toContain('"Saved on this device."');
    expect(plan).not.toContain('It will sync when you are online');
    expect(plan).toContain('Saved to your schedule.');
    expect(api).toContain('struct MealPlanSaveResponse');
  });

  it('retries a pending sync (needsSync) on appear, after save, and when back online', () => {
    expect(store).toContain('var needsSync: Bool');
    expect(plan).toContain('needsSync: true');
    expect(plan).toContain('func syncPendingWeek()');
    expect(plan).toContain('week.needsSync');
    expect(plan).toContain('latest.needsSync = false');
    expect(plan).toContain('rowId: week.rowId');
    expect(plan).toContain('!Build13ProofLaunch.isActive');
    expect(plan).toMatch(/\.onAppear \{[\s\S]*syncPendingWeek\(\)/);
    expect(plan).toMatch(/\.onChange\(of: network\.isOnline\)[\s\S]*syncPendingWeek\(\)/);
  });

  it('restores the saved week once, never over a notice-only result', () => {
    expect(plan).toContain('didRestore');
    expect(plan).toContain('!didRestore && planNotice == nil');
  });

  it('plan models are encodable and the ingredients still decode as before', () => {
    for (const t of ['MealPlanPayload', 'MealPlanDay', 'MealPlanMeals', 'MealPlanMeal', 'MealPlanTotals']) {
      expect(api).toMatch(new RegExp('struct ' + t + ': Decodable, Encodable'));
    }
    expect(api).toContain('struct MealPlanIngredient: Equatable, Encodable');
    expect(api).toContain('ingredients = list.compactMap { $0.asIngredient }');
  });

  it('undo only says Not saved yet when the week differs from the saved one', () => {
    expect(plan).toContain('"Last change undone. Not saved yet." : "Last change undone."');
  });
});

describe('iOS build 13: shopping ticks are per plan', () => {
  const plan = read('FitMunch/Views/MealPlanView.swift');
  it('the ticks key includes the plan key and old global ticks are not migrated', () => {
    expect(plan).toContain('"planShoppingTicks." + SavedWeekStore.scope(userId) + "." + planKey');
    expect(plan).toContain('userId: auth.user?.id, planKey:');
    expect(plan).not.toContain('"planShoppingTicks.items"');
    expect(plan).toContain('planOrigin ?? PlanShoppingAggregator.planKey');
  });
});

describe('iOS build 13: rendered proof (M1)', () => {
  const launch = read('FitMunch/Utilities/Build13ProofLaunch.swift');
  const auth = read('FitMunch/Networking/AuthManager.swift');
  const test = read('FitMunchUITests/Build13ProofUITests.swift');
  const wf = read('.github/workflows/ios-build13-proof.yml');

  it('the launch mode is Debug only and does not set ScreenshotLaunch', () => {
    expect(launch).toContain('"-Build13Proof"');
    expect(launch).toContain('"-Build13ProofFallback"');
    expect(launch).toContain('"-Build13ProofReset"');
    expect(launch).toMatch(/#if DEBUG[\s\S]*ProcessInfo\.processInfo\.arguments\.contains\(name\)[\s\S]*#else\s+return false/);
    expect(launch).not.toContain('ScreenshotLaunch.isActive');
    expect(auth).toContain('Build13ProofLaunch.isActive');
  });

  it('proof mode never syncs to the backend', () => {
    expect(read('FitMunch/Views/MealPlanView.swift')).toContain('!Build13ProofLaunch.isActive');
  });

  it('the UI test captures the named surfaces on both device families', () => {
    for (const s of [
      'a-plan-ingredients-quantities',
      'b-shopping-list-ticked',
      'b-shopping-list-ticked-after-relaunch',
      'c-after-repeat',
      'c-after-alternate',
      'c-after-save',
      'c-saved-week-restored',
      'c-undo-after-save',
      'd-fallback-banner',
      'e-targets-sheet',
      'e-home-rings-after-targets',
    ]) {
      expect(test).toContain('"' + s + '"');
    }
    for (const id of [
      'plan-repeat-day', 'plan-alt-open', 'plan-alt-apply', 'plan-save-week', 'plan-undo',
      'plan-edit-status', 'plan-notice', 'plan-shopping-item-', 'today-set-targets',
      'targets-sheet', 'targets-save', 'today-rings',
    ]) {
      expect(test).toContain(id);
    }
    expect(test).toContain('Ticked');
    expect(test).toContain('Not saved yet');
    expect(test).toContain('/tmp/fitmunch-build13-proof/');
    expect(test).toContain('SCREENSHOT_DIR');
    expect(test).toContain('.keepAlways');
    expect(test).toContain('"iphone"');
    expect(test).toContain('"ipad"');
    expect(test).toContain('terminate()');
  });

  it('the workflow runs an iPhone and an iPad and uploads the artifact', () => {
    expect(wf).toContain('runs-on: macos-26');
    expect(wf).toContain('pull_request:');
    expect(wf).toContain('workflow_dispatch:');
    expect(wf).toContain('contents: read');
    expect(wf).toContain('xcodegen generate');
    expect(wf).toContain("'iPhone '");
    expect(wf).toContain("'iPad '");
    expect(wf).toContain('for device in iphone ipad');
    expect(wf).toContain('-only-testing:FitMunchUITests/Build13ProofUITests');
    expect(wf).toContain('CODE_SIGNING_ALLOWED=NO');
    expect(wf).toContain('artifacts/build13-proof/');
    expect(wf).toContain('name: fitmunch-ios-plan-proof');
    expect(wf).toMatch(/if: always\(\)/);
    expect(wf).toContain('!**/DerivedData/**');
  });

  it('the workflow runs both devices after a failure and still fails the job', () => {
    expect(wf).toContain('set +e');
    expect(wf).toContain('PIPESTATUS');
    expect(wf).toContain('if [[ "$rc" -ne 0 ]]; then status=1; fi');
    expect(wf).toContain('exit "$status"');
    // copy of PNGs happens inside the loop, before the exit
    expect(wf.indexOf('/tmp/fitmunch-build13-proof/$device')).toBeGreaterThan(wf.indexOf('for device in iphone ipad'));
    expect(wf.indexOf('/tmp/fitmunch-build13-proof/$device')).toBeLessThan(wf.indexOf('exit "$status"'));
  });

  it('proof mode seeds Home meals without ScreenshotLaunch, and the scroll helper does not flip direction', () => {
    expect(read('FitMunch/Utilities/ScreenshotLaunch.swift')).toContain('guard isActive || Build13ProofLaunch.isActive');
    expect(test).toContain('startDirection');
    expect(test).toContain('press(forDuration: 0.05, thenDragTo:');
    expect(test).toContain('scrollToTop(');
    expect(test).toContain('containing(.button, identifier: "today-set-targets")');
  });
});

describe('iOS build 13: guards on the files added in this round', () => {
  const added = [
    'FitMunch/Utilities/SavedWeekStore.swift',
    'FitMunch/Utilities/Build13ProofLaunch.swift',
    'FitMunchUITests/Build13ProofUITests.swift',
    '.github/workflows/ios-build13-proof.yml',
    'FitMunch/Views/MealPlanView.swift',
  ];
  const dashes = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']');
  for (const file of added) {
    it(file + ' has no em or en dash, no offerings.current, no banned words', () => {
      const text = read(file);
      expect(text).not.toMatch(dashes);
      expect(text).not.toMatch(/offerings\s*\.\s*current/);
      expect(text).not.toMatch(/Pty Ltd|inc\. GST|Grok|Gemini/);
    });
  }
});
