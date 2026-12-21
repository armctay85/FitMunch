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

  it('has the sheet with its identifiers and both entry points', () => {
    expect(settings).toContain('struct DailyTargetsSheet');
    expect(settings).toContain('Set your daily targets');
    for (const id of ['targets-sheet', 'targets-save', 'targets-reset', 'targets-age', 'targets-height', 'targets-weight', 'me-daily-targets']) {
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
