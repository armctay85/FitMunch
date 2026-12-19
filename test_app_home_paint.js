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
    const src = ['setHomeRetry', 'setHomeStaleNote', 'clearHomeLoading', 'maybePromptGoals', 'paintPortalLoadError', 'loadPortalHome'].map(sliceFn).join('\n');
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

  test('signed-in first paint shows the shell and a quiet skeleton, not a blank page or loading text', () => {
    const head = html.slice(0, html.indexOf('</head>'));
    expect(head).toMatch(/fm_token'\)\) \{[^}]*'fm-pending'[^}]*'fm-home-loading'/);
    expect(html).toContain('html.fm-pending:not(.fm-authed) .topnav{display:flex!important}');
    expect(html).toContain('html.fm-pending:not(.fm-authed) .shell{display:flex!important}');
    expect(html).toMatch(/html\.fm-home-loading #portal-greeting,html\.fm-home-loading #portal-pt-name,html\.fm-home-loading #view-portal-home \.metric-value\{color:transparent!important/);
    expect(html).not.toMatch(/<html[^>]*fm-(authed|home-loading)/);
    expect(sliceFn('paintPortalLoadError')).toMatch(/clearHomeLoading\(\)/);
  });

  test('readMealPlans keeps no-store and refetch semantics', () => {
    const src = sliceFn('readMealPlans');
    expect(src).toContain("'Cache-Control': 'no-store'");
    expect(src).toContain("once('no-store')");
    expect(src).toContain("once('reload')");
  });
});

describe('A1: no blank first paint for a signed-in user', () => {
  test('pending override reveals the top nav and shell, not the mobile nav', () => {
    expect(html).toContain('html.fm-pending:not(.fm-authed) .topnav{display:flex!important}');
    expect(html).toContain('html.fm-pending:not(.fm-authed) .shell{display:flex!important}');
    expect(html).not.toMatch(/html\.fm-pending:not\(\.fm-authed\) \.mobile-nav/);
    expect(html).not.toMatch(/html\.fm-pending:not\(\.fm-authed\) \.mob-nav-more/);
  });

  test('desktop reserves the 200px sidebar inside a min-width:768px media query', () => {
    expect(html).toContain("@media(min-width:768px){html.fm-pending:not(.fm-authed) .shell::before{content:'';flex:0 0 200px;border-right:1px solid var(--line);background:var(--surface)}}");
  });

  test('nav-user and the upgrade button stay hidden while pending', () => {
    expect(html).toContain('html.fm-pending:not(.fm-authed) .nav-user,html.fm-pending:not(.fm-authed) #btn-upgrade{visibility:hidden}');
  });

  test('the original hide rule is unchanged', () => {
    expect(html).toContain([
      'html:not(.fm-authed) .topnav,',
      'html:not(.fm-authed) .shell,',
      'html:not(.fm-authed) .mobile-nav,',
      'html:not(.fm-authed) .mob-nav-more{display:none!important}',
    ].join('\n'));
  });

  test('fm-authed is added only after /auth/me', () => {
    const authMe = html.indexOf("API('/auth/me')");
    const added = html.indexOf("classList.add('fm-authed')");
    expect(authMe).toBeGreaterThan(0);
    expect(added).toBeGreaterThan(authMe);
  });
});

describe('A2: skeleton instead of loading text', () => {
  test('skeleton CSS is scoped to Home and the animation is disabled for reduced motion', () => {
    const sel = 'html.fm-home-loading #portal-greeting,html.fm-home-loading #portal-pt-name,html.fm-home-loading #view-portal-home .metric-value';
    expect(html).toContain(sel + '{color:transparent!important;border-radius:4px;background:linear-gradient(90deg,#f3f4f6 25%,#e5e7eb 50%,#f3f4f6 75%);background-size:200% 100%;animation:hw-shimmer 1.2s ease-in-out infinite}');
    expect(html).toContain('html.fm-home-loading #view-portal-home .metric-value{min-width:3ch;display:inline-block}');
    expect(html).toContain('@media (prefers-reduced-motion:reduce){html.fm-home-loading #portal-greeting,html.fm-home-loading #portal-pt-name,html.fm-home-loading #view-portal-home .metric-value{animation:none;background:#f3f4f6}}');
  });

  test('loading strings and tiles stay in the DOM', () => {
    expect(html).toContain('id="portal-greeting">Good morning<');
    expect(html).toContain('Loading your data…');
    for (const id of ['pm-meals', 'pm-cals', 'pm-workouts', 'pm-streak']) {
      expect(html).toMatch(new RegExp('id="' + id + '"[^>]*>…<'));
    }
  });

  test('the class is cleared on success before the goals prompt', () => {
    expect(html).toContain("h.classList.remove('fm-home-loading')");
    const m = html.match(/^([ \t]*)(?:async\s+)?function\s+paintPortalPayload\b/m);
    expect(m).not.toBeNull();
    const rest = html.slice(m.index);
    const endIdx = rest.indexOf('\n' + m[1] + '}\n');
    const body = endIdx >= 0 ? rest.slice(0, endIdx) : rest;
    const ready = body.indexOf("portalMeState = 'ready';");
    const clear = body.indexOf('clearHomeLoading();');
    const prompt = body.indexOf('maybePromptGoals(ticket);');
    expect(ready).toBeGreaterThanOrEqual(0);
    expect(clear).toBeGreaterThan(ready);
    expect(prompt).toBeGreaterThan(clear);
  });
});

describe('A3: no "then ." trial banner flash', () => {
  const slotRe = /<span data-fm-price="premiumMonthly"><\/span>/g;

  test('both premiumMonthly slots are empty in the static file', () => {
    expect(html).toContain('<p id="trial-banner-price">Then <span data-fm-price="premiumMonthly"></span>.</p>');
    expect(html).toContain('<p>Start the 14-day trial, then <span data-fm-price="premiumMonthly"></span>. Cancel before the trial ends');
    expect(html.match(/data-fm-price="premiumMonthly"/g).filter(Boolean).length).toBeGreaterThanOrEqual(2);
    expect(html.match(slotRe)).toHaveLength(2);
  });

  test('CSS guard hides the sentence while its slot is empty, without display:none', () => {
    expect(html).toContain('#trial-banner-price:has([data-fm-price="premiumMonthly"]:empty){visibility:hidden}');
    expect(html).toContain('#home-upgrade-nudge .trial-banner-copy p:has([data-fm-price="premiumMonthly"]:empty){visibility:hidden}');
  });

  test('fillFmPrices writes textContent so :empty clears', () => {
    expect(sliceFn('fillFmPrices')).toMatch(/\.textContent = /);
  });

  test('price count matches the RB8d baseline and no supermarket names are added', () => {
    const prices = html.match(/(?:A\$|\$)\s?\d+(?:\.\d{2})?/g) || [];
    expect(prices).toHaveLength(13);
  });
});

describe('M-1: pending gate is out of layout flow', () => {
  test('app-gate is display:none while fm-pending so nav and shell paint above the fold', () => {
    expect(html).toContain('html.fm-pending #app-gate{display:none!important}');
    expect(html).not.toContain('html.fm-pending #app-gate{visibility:hidden}');
    expect(html).toContain('html.fm-authed #app-gate{display:none}');
  });

  test('head adds fm-pending only when localStorage has fm_token', () => {
    const head = html.slice(0, html.indexOf('</head>'));
    expect(head).toMatch(/if \(localStorage\.getItem\('fm_token'\)\) \{[^}]*classList\.add\('fm-pending'\)/);
    expect(head.match(/add\('fm-pending'\)/g)).toHaveLength(1);
  });
});
