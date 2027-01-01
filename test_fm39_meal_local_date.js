'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// Times in Australia/Melbourne: AEDT new year boundary and AEST winter.
const CASES = [
  ['2027-01-02T06:00:00+11:00', '2027-01-02'],
  ['2027-01-02T06:21:00+11:00', '2027-01-02'],
  ['2027-01-02T10:59:00+11:00', '2027-01-02'],
  ['2027-01-02T23:59:00+11:00', '2027-01-02'],
  ['2027-07-02T06:21:00+10:00', '2027-07-02'],
  ['2027-07-02T09:59:00+10:00', '2027-07-02']
];

function functionSource(src, name) {
  const m = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(').exec(src);
  if (!m) throw new Error('Missing function ' + name);
  const end = /\n\}[^\n]*(?:\n|$)/g;
  end.lastIndex = m.index;
  const close = end.exec(src);
  if (!close) throw new Error('Missing end of function ' + name);
  return src.slice(m.index, close.index + 2);
}

function clock(now) {
  const instant = Date.parse(now);
  return class FixedDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(instant);
      else super(...args);
    }
    static now() { return instant; }
  };
}

async function runScenario(kind, now) {
  const posts = [];
  const item = { name: 'Oats', nutrition: { calories: 120, protein: 5, carbs: 20, fat: 2 }, qty: '1' };
  const elements = {
    'scan-meal-type': { value: 'breakfast' },
    'cb-select-all': { checked: true },
    'lm-food': { value: 'Oats' },
    'lm-search': { value: '' },
    'lm-meal': { value: 'breakfast' },
    'lm-cals': { value: '120' },
    'lm-protein': { value: '5' },
    'lm-carbs': { value: '20' },
    'lm-fat': { value: '2' },
    'lm-serving-g': { value: '' }
  };
  const ctx = {
    Date: clock(now),
    console,
    S: { user: { id: 'u1' }, mealsDate: '2026-12-30', lastScan: { byCategory: { pantry: [item] } }, portalData: { recentMeals: [] } },
    document: {
      getElementById: (id) => elements[id] || null,
      querySelectorAll: (sel) => sel.includes(':checked') ? [{ dataset: { idx: '0' }, checked: true }] : []
    },
    API: async (url, opts) => {
      if (url === '/meals/log') posts.push(JSON.parse(opts.body));
      return { success: true };
    },
    toast() {}, paintLoggedCalories() {}, loadTodayMeals() {},
    homeMealHeadsUp() { return []; },
    showModalError(_id, msg) { throw new Error(msg); },
    clearModalError() {}, closeModal() {}, resetMealModal() {},
    window: { dailyLog: { meals: {}, totalCalories: 0 } },
    showLoading() {}, getCurrentUserId() { return 'u1'; },
    updateFoodLogDisplay: async () => {},
    updateProfileDisplay() {},
    require: () => { throw new Error('not preloaded'); }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('public/js/fm-dates.js'), ctx);

  if (kind === 'legacy-identity' || kind === 'legacy-standalone') {
    delete ctx.getCurrentUserId;
    if (kind === 'legacy-identity') {
      vm.runInContext(read('public/js/fm-identity.js'), ctx);
    } else {
      const s = read('public/script.js');
      const a = s.indexOf('(function ensureIdentityHelpers()');
      const marker = 'const getCurrentDate = globalThis.getCurrentDate;';
      const b = s.indexOf(marker, a);
      vm.runInContext(s.slice(a, b), ctx);
    }
    Object.assign(ctx, {
      getCurrentDate: ctx.getCurrentDate,
      showNotification() {}, hideLoading() {}, showError() {}
    });
    ctx.localStorage = { getItem() { return 'u1'; }, setItem() {} };
    ctx.getCurrentUserId = () => 'u1';
    ctx.fitMunchAPI = { logMeal: async (_u, date) => { posts.push({ date }); } };
    if (typeof ctx.getCurrentDate !== 'function') throw new Error('getCurrentDate missing');
    vm.runInContext(functionSource(read('public/script.js'), 'addFoodToLog'), ctx);
    await ctx.addFoodToLog({ name: 'Oats', calories: 120 }, 'breakfast');
    return posts;
  }

  if (kind === 'home') {
    vm.runInContext(functionSource(read('public/app.html'), 'logHomeMeal'), ctx);
    await ctx.logHomeMeal({ disabled: false, dataset: {}, textContent: 'Log' }, { name: 'Oats', slot: 'breakfast', calories: 120, protein: 5 });
    for (const m of ctx.S.portalData.recentMeals) posts.push({ date: m.date, local: true });
    return posts;
  }
  const name = kind === 'scan' ? 'logScannedItems' : 'logMealEntry';
  vm.runInContext(functionSource(read('public/app.html'), name), ctx);
  await ctx[name]();
  return posts;
}

if (process.env.FM39_CHILD === '1') {
  (async () => {
    const out = {};
    for (const kind of ['home', 'scan', 'manual', 'legacy-identity', 'legacy-standalone']) {
      out[kind] = [];
      for (const [now] of CASES) {
        try { out[kind].push(await runScenario(kind, now)); }
        catch (e) { out[kind].push({ error: String(e && e.stack || e) }); }
      }
    }
    process.stdout.write('\nFM39_RESULT=' + JSON.stringify({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, out }) + '\n');
  })();
} else {
  describe('FM-39 meal dates', () => {
    let result;
    beforeAll(() => {
      // Jest sandbox cannot change the process time zone reliably; use a child process.
      const stdout = execFileSync(process.execPath, [__filename], {
        cwd: ROOT,
        env: { ...process.env, FM39_CHILD: '1', TZ: 'Australia/Melbourne' },
        encoding: 'utf8',
        timeout: 15000
      });
      const line = stdout.split('\n').find((l) => l.startsWith('FM39_RESULT='));
      result = JSON.parse(line.slice('FM39_RESULT='.length));
    });

    const dayOf = (d) => String(d).slice(0, 10);

    test.each(['home', 'scan', 'legacy-identity', 'legacy-standalone'])('%s writes meals to the local Melbourne day', (kind) => {
      expect(result.timeZone).toBe('Australia/Melbourne');
      const actual = result.out[kind].map((posts) => Array.isArray(posts) ? posts.map((p) => dayOf(p.date)) : posts);
      const expected = CASES.map(([, day]) => kind === 'home' ? [day, day] : [day]);
      expect(actual).toEqual(expected);
    });

    test('manual logging keeps the day the customer selected', () => {
      for (const posts of result.out.manual) {
        expect(posts).toHaveLength(1);
        expect(posts[0].date).toBe('2026-12-30T00:00:00.000Z');
      }
    });

    test('no meal-date write path uses the UTC date', () => {
      const app = read('public/app.html');
      const blockers = [];
      const utc = /\btoISOString\s*\(|\bgetUTC(?:FullYear|Month|Date)\s*\(|\.toJSON\s*\(|timeZone\s*:\s*['"]UTC['"]/;
      const files = [];
      const walk = (dir, exts) => {
        for (const ent of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
          const rel = path.join(dir, ent.name);
          if (ent.isDirectory()) walk(rel, exts);
          else if (exts.test(ent.name)) files.push(rel);
        }
      };
      walk('public', /\.(html|js|mjs)$/);
      walk('FitMunch', /\.swift$/);

      let discovered = 0;
      for (const f of files) {
        const src = read(f);
        // Every browser or iOS request that creates a meal log.
        const re = /['"](?:\/api)?\/meals\/log['"]|\b(?:fitMunchAPI|window\.fitMunchAPI)\.logMeal\s*\(/g;
        let m;
        while ((m = re.exec(src))) {
          discovered++;
          const before = src.slice(0, m.index);
          const starts = f.endsWith('.swift')
            ? /\bfunc\s+\w+/g
            : /(?:^|\n)(?:async\s+)?function\s+\w+\s*\(/g;
          let start = 0;
          let s;
          while ((s = starts.exec(before))) start = s.index;
          let end;
          if (f.endsWith('.swift')) {
            const next = /\n\s*(?:(?:private|static|public|internal|fileprivate|@\w+)\s+)*func\s+\w+/g;
            next.lastIndex = m.index;
            const n = next.exec(src);
            end = n ? n.index : src.length;
          } else {
            const n = src.indexOf('\n}', m.index);
            end = n >= 0 ? n + 2 : src.length;
          }
          const scope = src.slice(start, end);
          if (f.endsWith('.swift')) {
            if (/ISO8601DateFormatter/.test(scope) || !/"date"\s*:/.test(scope) || !/Calendar|DateFormatter/.test(src + read('FitMunch/Networking/MealSync.swift'))) {
              blockers.push(f + ': iOS meal write does not send the local calendar day');
            }
            continue;
          }
          if (utc.test(scope)) blockers.push(f + ': ' + (scope.match(/function\s+(\w+)/) || [''])[0] + ' uses UTC');
          else if (!/fmMealDateIso|fmLocalDate|getCurrentDate/.test(scope)) blockers.push(f + ': meal write does not use local date helpers');
        }
      }
      expect(discovered).toBeGreaterThanOrEqual(6);

      for (const [name, src] of [
        ['public/script.js', read('public/script.js')],
        ['public/js/fm-identity.js', read('public/js/fm-identity.js')]
      ]) {
        const h = /function\s+getCurrentDate\s*\(\s*\)\s*\{[\s\S]*?\n\s*\};/.exec(src);
        expect(h).not.toBeNull();
        if (h && utc.test(h[0])) blockers.push(name + ': getCurrentDate uses UTC');
      }

      const home = functionSource(app, 'logHomeMeal');
      if (utc.test(home)) blockers.push('public/app.html: logHomeMeal writes a UTC meal date');

      expect(blockers).toEqual([]);
      expect(app).toMatch(/<script src="\/js\/fm-dates\.js(?:\?[^"]*)?"><\/script>/);
    });
  });
}
