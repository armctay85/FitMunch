'use strict';
// Home first paint: meal-plans read starts with /portal/me, and Chart.js does not block the head.
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, 'public/app.html'), 'utf8');

function sliceFn(name) {
  const start = html.indexOf('\nasync function ' + name + '(');
  const from = start >= 0 ? start : html.indexOf('\nfunction ' + name + '(');
  if (from < 0) throw new Error('missing ' + name);
  return html.slice(from + 1, html.indexOf('\n}\n', from) + 3);
}

describe('app.html Home paint', () => {
  test('chart script is deferred and keeps its version query', () => {
    expect(html).toMatch(/<script src="\/js\/chart\.umd\.min\.js\?v=84d0e233daba" defer><\/script>/);
  });

  test('Chart is only touched inside functions, never at load', () => {
    const uses = html.split('\n').filter((l) => /\bnew Chart\(|typeof Chart\b/.test(l));
    expect(uses.length).toBeGreaterThan(0);
    uses.forEach((l) => expect(l.startsWith(' ')).toBe(true));
  });

  test('loadPortalHome starts readMealPlans before /portal/me resolves', async () => {
    const calls = [];
    let releasePortal;
    const S = { user: { id: 'u1' }, portalData: null, token: 't' };
    const els = {};
    const document = { getElementById: (id) => (els[id] = els[id] || { style: {}, classList: { toggle() {} }, textContent: '' }) };
    const API = (p) => {
      calls.push('API ' + p);
      if (p === '/portal/me') return new Promise((r) => { releasePortal = () => r({ success: false }); });
      return Promise.resolve({ success: true });
    };
    const readMealPlans = () => { calls.push('readMealPlans'); return Promise.resolve({ kind: 'empty' }); };
    const stub = () => {};
    const src = ['setHomeRetry', 'setHomeStaleNote', 'maybePromptGoals', 'paintPortalLoadError', 'loadPortalHome'].map(sliceFn).join('\n');
    const mk = new Function('document', 'S', 'API', 'readMealPlans', 'FMHomeWeek', 'sessionStorage', 'rememberProfileFilters', 'prefillDietTags', 'renderGoalTargets', 'loadHomeWeek', 'openOnboarding', 'showHomeWeekError', 'calcStreak', 'escapeHtml', 'renderPortalPlan',
      'let portalHomeTicket = 0, portalMeState = "", currentView = "home", profileHomeTicket = 0, portalFreshTicket = 0;\n' + src + '\nreturn loadPortalHome;');
    const load = mk(document, S, API, readMealPlans, {}, { getItem() {}, setItem() {} }, stub, stub, stub, stub, stub, stub, stub, String, stub);
    const pending = load();
    // Both reads are in flight while /portal/me is still unresolved.
    expect(calls).toContain('readMealPlans');
    expect(calls).toContain('API /portal/me');
    expect(S.mealPlansPrefetch && typeof S.mealPlansPrefetch.p.then).toBe('function');
    releasePortal();
    await pending;
    expect(S.mealPlansPrefetch).toBeNull();
    expect(calls.filter((c) => c === 'readMealPlans')).toHaveLength(1);
  });

  test('loadHomeWeek reuses the prefetch once, only for the current load, else reads itself', () => {
    const src = sliceFn('loadHomeWeek');
    expect(src).toMatch(/S\.mealPlansPrefetch/);
    expect(src).toMatch(/pre\.ticket === portalHomeTicket/);
    expect(src).toMatch(/S\.mealPlansPrefetch = null/);
    expect(src).toMatch(/usePre \? pre\.p : readMealPlans\(\)/);
  });

  test('readMealPlans keeps no-store and refetch semantics', () => {
    const src = sliceFn('readMealPlans');
    expect(src).toContain("'Cache-Control': 'no-store'");
    expect(src).toContain("once('no-store')");
    expect(src).toContain("once('reload')");
  });
});
