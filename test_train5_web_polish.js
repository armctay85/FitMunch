'use strict';
// Web Release Train 5 (WEB-09 to WEB-14): static and behavioural checks on source and served HTML.
const fs = require('fs');
const path = require('path');

jest.mock('./lib/ai-client', () => ({
  hasProvider: jest.fn(() => true),
  providerName: jest.fn(() => 'xai'),
  chatJson: jest.fn(),
}));

const engine = require('./lib/meal-plan-engine');

const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const app = read('public/app.html');
const index = read('public/index.html');
const pricing = read('public/pricing.html');
const planner = read('meal-planner.js');

const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{FE0F}]/u;

function sliceFn(name) {
  const start = app.indexOf('\nasync function ' + name + '(');
  const from = start >= 0 ? start : app.indexOf('\nfunction ' + name + '(');
  if (from < 0) throw new Error('missing ' + name);
  return app.slice(from + 1, app.indexOf('\n}\n', from) + 3);
}

describe('WEB-09: SVG nav icons', () => {
  const sidebars = app.slice(app.indexOf('<nav class="sidebar" id="sidebar-pt"'), app.indexOf('<div class="main" id="app-main">'));
  const spans = [...sidebars.matchAll(/<span class="sb-icon"([^>]*)>([\s\S]*?)<\/span>/g)];

  test('every sidebar icon is an aria-hidden inline SVG with no emoji', () => {
    expect(spans.length).toBe(24);
    for (const m of spans) {
      expect(m[1]).toContain('aria-hidden="true"');
      expect(m[2]).toMatch(/^<svg class="fm-ico" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="#fi-[a-z]+"\/><\/svg>$/);
      expect(EMOJI.test(m[2])).toBe(false);
    }
  });

  test('every referenced symbol exists in the sprite', () => {
    const used = new Set([...app.matchAll(/#fi-([a-z]+)"/g)].map((m) => m[1]));
    const used2 = new Set([...app.matchAll(/fmIco\('([a-z]+)'\)/g)].map((m) => m[1]));
    for (const m of sliceFn('setupMobileNav').matchAll(/icon:\s*'([a-z]+)'/g)) used2.add(m[1]);
    for (const n of [...used, ...used2]) expect(app).toContain('<symbol id="fi-' + n + '"');
  });

  test('icon style is 20px stroke, currentColor, 1.75 width, round caps', () => {
    expect(app).toMatch(/\.fm-ico\{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1\.75;stroke-linecap:round;stroke-linejoin:round/);
  });

  test('labels, data-nav, ids and onclick are kept', () => {
    for (const label of ['Home', 'AI Coach', 'Log Meals', 'Log Workout', 'Progress', 'Meal Planner', 'Workout Planner', 'Shopping Lists', 'Receipt Scanner', 'Favourites', 'Billing', 'Trainer Dashboard', 'Coach plans', 'My Plan', 'Shopping List']) {
      expect(sidebars).toMatch(new RegExp('</span>' + label + '(</button>|<span)'));
    }
    for (const nav of ['portal-home', 'ai-coach', 'portal-meals', 'portal-workouts', 'portal-progress']) {
      expect(sidebars).toContain('data-nav="' + nav + '" onclick="nav(\'' + nav + '\')"');
    }
    for (const id of ['nav-ai-coach', 'nav-meal-plans', 'nav-workout-plans', 'nav-shopping-lists', 'nav-receipt-scanner', 'nav-favourites', 'nav-billing', 'nav-dashboard', 'nav-clients', 'nav-coach', 'nav-portal-home', 'nav-portal-plan', 'nav-portal-progress', 'sb-clients']) {
      expect(sidebars).toContain('id="' + id + '"');
    }
  });

  test('mobile bottom nav and More sheet carry no emoji', () => {
    const src = sliceFn('setupMobileNav');
    expect(EMOJI.test(src)).toBe(false);
    expect(src).toContain('<span class="mn-icon" aria-hidden="true">${fmIco(item.icon)}</span>${escapeHtml(item.label)}');
    expect(src).toContain("label:'Home'");
    expect(src).toContain('Sign Out');
    expect(sliceFn('fmIco')).toContain('aria-hidden="true"');
  });
});

describe('WEB-10: loading-state nav and Home hierarchy', () => {
  test('existing desktop sidebar placeholder is intact', () => {
    expect(app).toContain("@media(min-width:768px){html.fm-pending:not(.fm-authed) .shell::before{content:'';flex:0 0 200px;");
  });

  test('mobile bottom nav placeholder holds the 56px bar while pending, without un-hiding the real nav', () => {
    expect(app).toMatch(/@media\(max-width:767px\)\{html\.fm-pending:not\(\.fm-authed\) \.shell::after\{content:'';position:fixed;[^}]*height:calc\(56px \+ env\(safe-area-inset-bottom,0px\)\)/);
    expect(app).not.toMatch(/html\.fm-pending:not\(\.fm-authed\) \.mobile-nav/);
  });

  test('the account banner cannot shift the Home header while loading', () => {
    expect(app).toContain('html.fm-home-loading .account-status{display:none!important}');
  });

  test('Today is the primary block and quick actions are secondary, nothing removed', () => {
    expect(app).toContain('<div class="home-sec-label">Today</div>');
    expect(app).toContain('<div class="home-sec-label is-secondary">Quick actions</div>');
    expect(app).toMatch(/#view-portal-home \.metrics-row \.metric-value\{font-size:1\.9rem\}/);
    for (const id of ['home-quick-actions', 'portal-goal-banner', 'home-goals-nudge', 'pm-meals', 'pm-cals', 'pm-workouts', 'pm-streak', 'home-week']) {
      expect(app).toContain('id="' + id + '"');
    }
  });
});

describe('WEB-11: homepage hero and pricing toggle', () => {
  const hero = index.split('<header class="hero">')[1].split('</header>')[0];

  test('hero photo is eager, not lazy', () => {
    expect(hero).toMatch(/<img class="hero-food"[^>]*loading="eager"/);
    expect(hero).not.toMatch(/<img class="hero-food"[^>]*loading="lazy"/);
  });

  test('plain value sentence is in the hero and the H1 and H2 are intact', () => {
    expect(hero).toContain('<p class="hero-value">FitMunch plans your week of meals and workouts around your goal, then writes the shopping list for you.</p>');
    expect((hero.match(/<h1\b/g) || []).length).toBe(1);
    expect(hero).toContain('<h1 class="hero-display">Your body wrote the trolley.</h1>');
    expect(hero).toContain('<h2>Your week of meals, planned to your macros.</h2>');
    expect(hero).toContain('<p class="hero-sub">Set a goal.');
    expect(index).toMatch(/\.fold \.hero-value\{[^}]*color:#f7faf7/);
  });

  test('pricing toggle wraps, keeps 44px targets and the markup is unchanged', () => {
    expect(pricing).toMatch(/#billing-toggle \.fm-btn\{min-height:44px;min-width:44px/);
    expect(pricing).toMatch(/#billing-toggle\{flex-wrap:wrap;max-width:100%/);
    expect(pricing).toContain('data-billing="monthly" aria-pressed="true">Monthly</button>');
    expect(pricing).toContain('data-billing="annual" aria-pressed="false">Yearly <span class="save-badge" id="yearly-save" hidden></span></button>');
  });
});

describe('WEB-12: meal-plan provider is a clean string', () => {
  const input = { calories: 2100, protein: 160, days: 7, dietary: [] };
  const NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const meal = (cal) => ({ name: 'M', ingredients: [{ item: 'Chicken breast', qty: '150g' }], calories: cal, protein: Math.round(cal / 16), carbs: Math.round(cal / 9), fat: Math.round(cal / 40), prepMins: 10 });
  const plan = () => ({ planName: 'AI plan', summary: 's', days: NAMES.map((d) => ({ day: d, meals: { breakfast: meal(500), lunch: meal(550), dinner: meal(700), snack: meal(300) } })) });

  test('engine: missing provider tag falls back to xai on source ai', async () => {
    const r = await engine.generatePlan(input, { callAi: async () => ({ ok: true, data: plan() }) });
    expect(r.source).toBe('ai');
    expect(r.provider).toBe('xai');
  });

  test('engine: a blank or non-string tag also falls back, a real tag wins', async () => {
    for (const tag of ['', '  ', null, 7]) {
      const r = await engine.generatePlan(input, { callAi: async () => ({ ok: true, provider: tag, data: plan() }) });
      expect(r.provider).toBe('xai');
    }
    const r = await engine.generatePlan(input, { callAi: async () => ({ ok: true, provider: 'anthropic', data: plan() }) });
    expect(r.provider).toBe('anthropic');
  });

  test('engine: builder results keep provider null', async () => {
    const r = await engine.generatePlan(input, { callAi: null });
    expect(r.source).toBe('builder');
    expect(r.provider).toBeNull();
  });

  test('route helper: ai and ai_retry always give a string, builder gives none', () => {
    const start = planner.indexOf('function responseProvider(');
    const src = planner.slice(start, planner.indexOf('\n}\n', start) + 3);
    const responseProvider = new Function(src + '\nreturn responseProvider;')();
    expect(responseProvider({ source: 'ai', provider: undefined })).toBe('xai');
    expect(responseProvider({ source: 'ai_retry', provider: '' })).toBe('xai');
    expect(responseProvider({ source: 'ai', provider: 'openai' })).toBe('openai');
    expect(responseProvider({ source: 'builder', provider: null })).toBeUndefined();
    expect(planner).toContain('provider: responseProvider(result),');
  });

  test('/portal/me already reads in parallel (Promise.all), left unchanged', () => {
    const api = read('api_server.js');
    const at = api.indexOf("router.get('/portal/me'");
    expect(api.slice(at, at + 3000)).toContain('await Promise.all([');
  });
});

describe('WEB-13: 390px polish and the FM-104 error state', () => {
  test('Progress, Coach and Billing mobile rules are in the max-width:767px block', () => {
    const at = app.indexOf('/* WEB-13: 390px polish');
    const block = app.slice(at, app.indexOf('.modal-overlay{visibility:hidden}', at));
    expect(block).toContain('@media (max-width:767px){');
    expect(block).toMatch(/#view-billing \[style\*="grid-template-columns"\],#progress-charts-area \[style\*="grid-template-columns"\]\{grid-template-columns:minmax\(0,1fr\)!important\}/);
    expect(block).toMatch(/\{font-size:14px!important\}/);
    expect(block).toContain('#view-portal-progress #progress-log-body{overflow-x:auto');
    expect(block).toContain('#view-ai-coach .chat-bubble{font-size:14px');
  });

  test('error state is calm: soft surface, dark text, 44px primary button', () => {
    expect(app).toMatch(/#portal-plan-load-error\{background:#f4f7f5;border:1px solid #cfd8d2/);
    expect(app).toMatch(/#portal-plan-load-error \.et\{font-size:1rem;font-weight:700;color:#14201a/);
    expect(app).toMatch(/#portal-plan-load-error \.btn\{min-height:44px;min-width:44px;[^}]*background:#0c6428;color:#fff/);
    expect(app).toMatch(/#portal-home-retry:not\(\[hidden\]\)\{[^}]*min-height:44px;[^}]*background:#0c6428;color:#fff/);
    expect(app).toContain('#portal-home-retry[hidden]{display:none!important}');
  });

  test('exact strings and ids are kept', () => {
    const src = sliceFn('paintPortalLoadError');
    expect(src).toContain('"Couldn\'t load your data, try again"');
    expect(src).toContain("retry.textContent = 'Try again'");
    expect(src).toContain("retry.id = 'portal-home-retry'");
    expect(src).toContain('id="portal-plan-load-error"');
    expect(src).toContain('id="portal-plan-retry" onclick="loadPortalHome()">Try again</button>');
    expect(app).toContain("Couldn't refresh, showing your last numbers");
  });
});

describe('WEB-14: price slots and goals prompt', () => {
  test('the upgrade nudge is shown only after its price slot is filled, so it can never read "then ."', () => {
    const src = sliceFn('paintAccountTrial');
    expect(src.indexOf('await fillFmPrices(nudge)')).toBeGreaterThan(-1);
    expect(src.indexOf('await fillFmPrices(nudge)')).toBeLessThan(src.indexOf('nudge.hidden = !showUpgrade'));
    expect(src.indexOf('await fillFmPrices(banner)')).toBeLessThan(src.indexOf('banner.hidden = false'));
    expect(sliceFn('fillFmPrices')).toMatch(/el\.textContent = data\[key\]/);
  });

  test('no price is hard-coded into the static app page (slots stay empty, no price change)', () => {
    const slots = [...app.matchAll(/<span data-fm-price="premiumMonthly">([^<]*)<\/span>/g)].map((m) => m[1]);
    expect(slots).toHaveLength(2);
    for (const text of slots) expect(text).toBe('');
  });

  test('prompted flag is per account in localStorage with a sessionStorage fallback, and skips busy screens', () => {
    const src = sliceFn('maybePromptGoals');
    expect(src).toContain("'fm_goals_prompted_' + (S.user && S.user.id)");
    expect(src).toContain("typeof localStorage !== 'undefined'");
    expect(src).toMatch(/try \{ if \(ls && ls\.getItem\(promptKey\)\) return; \} catch/);
    expect(src).toContain("sessionStorage.getItem('fm_goals_prompted')");
    expect(src).toContain("contains('fm-home-loading')");
    expect(src).toContain("getElementById('checkout-return')");
    expect(src).toContain("'.modal-overlay.open'");
  });

  test('behaviour: per account, and skipped while a modal is open or Home is loading', () => {
    const mk = (opts) => {
      const ls = { data: Object.assign({}, opts.ls), getItem(k) { return k in this.data ? this.data[k] : null; }, setItem(k, v) { this.data[k] = v; } };
      const ss = { data: {}, getItem(k) { return k in this.data ? this.data[k] : null; }, setItem(k, v) { this.data[k] = v; } };
      const opened = [];
      const document = {
        documentElement: { classList: { contains: (c) => !!opts.loading && c === 'fm-home-loading' } },
        getElementById: () => (opts.checkout ? { hidden: false } : { hidden: true }),
        querySelector: () => (opts.modal ? {} : null),
      };
      const fn = new Function('S', 'localStorage', 'sessionStorage', 'document', 'openOnboarding', 'setTimeout',
        'let portalHomeTicket = 1, profileHomeTicket = 1, portalFreshTicket = 1, portalMeState = "ready";\n' + sliceFn('maybePromptGoals') + '\nreturn maybePromptGoals;');
      const S = { user: { id: opts.id || 'u1' }, goals: null, portalData: { pt: null, mealPlan: null } };
      return { run: () => fn(S, ls, ss, document, () => opened.push(1), (f) => f())(1), opened, ls, ss };
    };
    const a = mk({});
    a.run();
    expect(a.opened).toEqual([1]);
    expect(a.ls.data.fm_goals_prompted_u1).toBe('1');
    const seen = mk({ ls: { fm_goals_prompted_u1: '1' } });
    seen.run();
    expect(seen.opened).toEqual([]);
    const other = mk({ ls: { fm_goals_prompted_u1: '1' }, id: 'u2' });
    other.run();
    expect(other.opened).toEqual([1]);
    for (const busy of [{ modal: true }, { loading: true }, { checkout: true }]) {
      const m = mk(busy);
      m.run();
      expect(m.opened).toEqual([]);
    }
  });
});

describe('hygiene on Train 5 additions', () => {
  test('no em or en dashes, Pty Ltd or GST wording in the new test or new CSS', () => {
    const own = read('test_train5_web_polish.js');
    expect(/[\u2013\u2014]/.test(own)).toBe(false);
    const css = app.slice(app.indexOf('/* WEB-10: loading-state nav'), app.indexOf('.modal-overlay{visibility:hidden}'));
    expect(/[\u2013\u2014]/.test(css)).toBe(false);
    expect(/Pty Ltd|inc\. GST/i.test(css + index.split('<header class="hero">')[1].split('</header>')[0])).toBe(false);
  });
});
