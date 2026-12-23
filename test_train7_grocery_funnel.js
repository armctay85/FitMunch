'use strict';

const fs = require('fs');
const path = require('path');

const index = fs.readFileSync(path.join(__dirname, 'public/index.html'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, 'public/app.html'), 'utf8');

const band = (index.match(/<section class="grocery-band"[\s\S]*?<\/section>/) || [''])[0];
const step2 = (app.match(/<div id="fr-step-2"[\s\S]*?<div class="fr-paths">/) || [''])[0];
const quick = (app.match(/<div class="quick-actions" id="home-quick-actions">[\s\S]*?<\/div>\s*\n\s*<!-- Goals banner/) || [''])[0];
const added = `${band}\n${step2}\n${quick}`;

describe('grocery tool earlier in the funnel', () => {
  test('homepage links to the grocery planner before #loop', () => {
    const link = index.indexOf('href="/app.html#shopping" data-fm-track="home_grocery_band"');
    expect(link).toBeGreaterThan(-1);
    expect(link).toBeLessThan(index.indexOf('id="loop"'));
    expect(link).toBeGreaterThan(index.indexOf('</header>'));
    expect(band).toMatch(/<h2>[^<]+<\/h2>/);
    expect(band).toMatch(/class="btn btn-leaf"/);
  });

  test('band is mobile safe: full width button, 44px+ target, no fixed widths', () => {
    expect(index).toMatch(/\.grocery-band \.btn\{width:100%;min-height:48px;box-sizing:border-box/);
    expect(index).not.toMatch(/\.grocery-band[^{]*\{[^}]*(?:[^-]width:\d+px|white-space:nowrap)/);
  });

  test('first-run step 2 links to the grocery list', () => {
    expect(step2).toContain('href="/app.html#shopping"');
    expect(step2).not.toContain('href="/grocery-meal-planner"');
    expect(step2).toMatch(/shopping list/i);
    expect(app).toMatch(/#app-gate \.fr-grocery a\{[^}]*min-height:44px/);
    const whole = (app.match(/<div id="fr-step-2"[\s\S]*?id="fr-back"/) || [''])[0];
    expect(whole).toContain('href="/login.html#register"');
    expect(whole).toContain('href="/login.html?plan=premium#register"');
  });

  test('Home quick actions has a Shopping list action for the role', () => {
    expect(quick).toContain('id="home-shopping-action"');
    expect(quick).toContain("nav(S.role === 'client' ? 'portal-shopping' : 'shopping-lists')");
    expect(quick).toContain('Shopping list');
    for (const old of ["nav('portal-meals')", "nav('receipt-scanner')", "nav('ai-coach')", "nav('meal-plans')", 'id="home-coach-action"']) {
      expect(quick).toContain(old);
    }
  });

  test('all pre-existing homepage sections and first-run ids remain', () => {
    for (const id of ['loop', 'engine', 'coach-door', 'plan-from-here', 'first-scan', 'faq', 'pricing']) {
      expect(index).toContain(`id="${id}"`);
    }
    expect(index).toContain('class="trust"');
    expect(index).toContain('data-fm-track="hero_trial"');
    expect(index).toContain('See your week');
    for (const id of ['app-gate', 'fr-step-2', 'fr-week', 'fr-back', 'home-quick-actions']) {
      expect(app).toContain(`id="${id}"`);
    }
    const order = ['id="loop"', 'id="engine"', 'id="coach-door"', 'id="plan-from-here"', 'id="first-scan"', 'id="faq"', 'id="pricing"'].map((s) => index.indexOf(s));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test('added copy hygiene', () => {
    expect(added.length).toBeGreaterThan(500);
    expect(added).not.toMatch(/[–—]/);
    expect(added).not.toMatch(/saving|savings|cheap|special|pty ltd|inc\. ?gst|grok|google|gemini/i);
    expect(added).not.toMatch(/woolworths|coles|aldi|\biga\b|costco/i);
    expect(added).not.toMatch(/\$\s*\d|A\$|\d\s*(?:dollars|cents)/i);
  });
});

describe('M1 guest grocery panel', () => {
  const panel = (app.match(/<div id="fr-guest-grocery" hidden>[\s\S]*?<\/div>\s*<\/div>\s*<\/div>\s*\n<!-- TOP NAV/) || [''])[0];
  const guestJs = (app.match(/\/\/ ── GUEST GROCERY LIST[\s\S]*?function trialEndPhrase/) || [''])[0];

  test('panel exists with goal, days and people controls', () => {
    expect(panel).toContain('id="gg-goal"');
    for (const g of ['Lose fat', 'Maintain', 'Build muscle', 'General fitness']) expect(panel).toContain(g);
    expect(panel).toMatch(/id="gg-days"[\s\S]*value="3"[\s\S]*value="5"[\s\S]*value="7"/);
    expect(panel).toMatch(/id="gg-people"[\s\S]*value="1"[\s\S]*value="4"/);
    expect(panel).toContain('id="gg-add-form"');
    expect(panel).toContain('id="gg-count"');
  });

  test('panel has CTA, sign in and first week links', () => {
    expect(panel).toContain('href="/login.html?next=shopping#register">Create a free account to save this list');
    expect(panel).toContain('href="/login.html?next=shopping">Sign in');
    expect(panel).toContain('href="/app.html">Build your first week');
  });

  test('script: aisles, checkboxes, count, localStorage, guest only on #shopping', () => {
    for (const aisle of ['Produce', 'Meat and seafood', 'Dairy and eggs', 'Bakery', 'Pantry']) expect(guestJs).toContain(`'${aisle}'`);
    expect(guestJs).toContain('type="checkbox"');
    expect(guestJs).toContain("' ticked'");
    expect(guestJs).toContain("localStorage.setItem(GG_KEY");
    expect(guestJs).toContain("location.hash === '#shopping'");
    expect(guestJs).toContain("addEventListener('hashchange'");
    expect(guestJs).not.toMatch(/fetch\(|API\(/);
    expect(app).toMatch(/else \{ bindFirstRun\(\); initGuestGrocery\(\); \}/);
    expect(app).toMatch(/#app-gate \.gg-item input\[type=checkbox\]\{[^}]*width:24px/);
    expect(app).toMatch(/#app-gate \.fr-card \.gg-item\{[^}]*min-height:44px/);
    expect(app).toMatch(/\.gg-item\.gg-done \.gg-name[^{]*\{text-decoration:line-through/);
  });

  test('guest panel copy hygiene', () => {
    const blob = `${panel}\n${guestJs}`;
    expect(blob.length).toBeGreaterThan(1000);
    expect(blob).not.toMatch(/[–—]/);
    expect(blob).not.toMatch(/saving|savings|cheap|special|pty ltd|inc\. ?gst|grok|google|gemini/i);
    expect(blob).not.toMatch(/woolworths|coles|aldi|\biga\b/i);
  });
});

describe('M2 client portal shopping', () => {
  const fn = (app.match(/async function renderPortalShopping\(\) \{[\s\S]*?\n\}/) || [''])[0];
  const view = (app.match(/<div class="view" id="view-portal-shopping">[\s\S]*?id="portal-shopping-body"/) || [''])[0];

  test('fetches the fresh list and falls back to portal data', () => {
    expect(fn).toContain("API('/shopping-list')");
    expect(fn.indexOf("API('/shopping-list')")).toBeLessThan(fn.indexOf('S.portalData.shoppingLists'));
    expect(fn).toContain('S.shoppingLists = r.lists');
  });

  test('view has manual list and meal plan actions, neutral copy', () => {
    expect(view).toContain("openModal('modal-manual-list')");
    expect(view).toContain('+ Manual list');
    expect(view).toContain('+ From meal plan');
    expect(view).toContain('Generated from your meal plan.');
    expect(view).not.toContain('assigned meal plan');
  });

  test('empty state offers both actions; delete and save refresh the portal view', () => {
    expect(app).toMatch(/Build meal plan →<\/button><button class="btn btn-ghost2 ea" onclick="openModal\('modal-manual-list'\)">\+ Manual list/);
    expect(app).toMatch(/if \(currentView === 'portal-shopping'\) renderShoppingLists\(S\.shoppingLists, 'portal-shopping-body'\)/g);
    const del = (app.match(/async function deleteShoppingList[\s\S]*?\n\}/) || [''])[0];
    expect(del).toContain('portal-shopping-body');
  });
});

describe('S1 login next=shopping', () => {
  const login = fs.readFileSync(path.join(__dirname, 'public/login.html'), 'utf8');
  test('redirectAfterAuth sends only the literal shopping value to #shopping', () => {
    expect(login).toMatch(/!plan && urlParams\.get\('next'\) === 'shopping'\) \{\s*window\.location\.href = '\/app\.html#shopping';/);
    expect(login).not.toMatch(/location\.href = urlParams\.get\('next'\)/);
  });
});

// R3: guest list import, whitespace lines, literal markup, copy
describe('R3 guest grocery import into the account', () => {
  const vm = require('vm');
  const core = app.slice(app.indexOf("const GG_KEY = 'fm_guest_grocery';"), app.indexOf('function ggRender()'));
  const imp = app.slice(app.indexOf('const GG_IMPORT_NAME'), app.indexOf('// ── SHOPPING LISTS ──'));
  const shopText = (app.match(/function shopText[\s\S]*?\n\}/) || [''])[0];

  function makeEnv(opts) {
    const o = opts || {};
    const store = {};
    if (o.guest) store.fm_guest_grocery = JSON.stringify(o.guest);
    const calls = [];
    const server = (o.lists || []).slice();
    const ctx = {
      S: { token: 't', user: { id: 'u1' }, shoppingLists: [] },
      currentView: '',
      localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
      toast: () => {},
      renderShoppingLists: () => {},
      API: async (p, init) => {
        const opt = init || {};
        calls.push([p, opt.method || 'GET']);
        if (opt.method === 'POST') {
          if (o.failPost) throw new Error('boom');
          const body = JSON.parse(opt.body);
          server.unshift({ id: server.length + 1, name: body.name, items: body.items });
          return { success: true, list: server[0] };
        }
        return { success: true, lists: server.slice() };
      },
    };
    vm.createContext(ctx);
    vm.runInContext(core + '\n' + shopText + '\n' + imp + '\nthis.run = importGuestGrocery; this.items = ggImportItems;', ctx);
    return { ctx, store, calls, server };
  }
  const guest = { goal: 'build', days: 3, people: 2, ticked: { 'Produce|Bananas': true, 'Your items|Guest bananas': true }, custom: [{ name: 'Guest bananas' }] };
  const posts = (env) => env.calls.filter((c) => c[1] === 'POST');

  test('payload comes from the guest state with ticked and custom items', async () => {
    const env = makeEnv({ guest });
    await env.ctx.run();
    const saved = env.server[0];
    expect(saved.name).toBe('My grocery list');
    expect(saved.items.find((i) => i.name === 'Bananas')).toMatchObject({ category: 'Produce', qty: '6', checked: true });
    expect(saved.items.find((i) => i.name === 'Eggs').checked).toBe(false);
    expect(saved.items.find((i) => i.name === 'Guest bananas')).toMatchObject({ category: 'Your items', checked: true });
    expect(env.ctx.S.shoppingLists).toHaveLength(1);
  });

  test('idempotent: second boot, reload and racing calls create one list', async () => {
    const env = makeEnv({ guest });
    await Promise.all([env.ctx.run(), env.ctx.run()]);
    await env.ctx.run();
    expect(posts(env)).toHaveLength(1);
    expect(env.store['fm_guest_grocery_import:u1']).toBe('done');
    expect(env.store.fm_guest_grocery).toBeUndefined();
    await env.ctx.run();
    expect(posts(env)).toHaveLength(1);
  });

  test('same account, sign out, NEW guest list imports; identical re-save does not duplicate', async () => {
    const env = makeEnv({ guest });
    await env.ctx.run();
    expect(posts(env)).toHaveLength(1);
    const next = { goal: 'cut', days: 5, people: 1, ticked: {}, custom: [{ name: 'Oats' }] };
    env.store.fm_guest_grocery = JSON.stringify(next);
    expect(await env.ctx.run()).toBe(true);
    expect(posts(env)).toHaveLength(2);
    expect(env.store.fm_guest_grocery).toBeUndefined();
    env.store.fm_guest_grocery = JSON.stringify(next);
    await env.ctx.run();
    expect(posts(env)).toHaveLength(2);
    expect(env.store.fm_guest_grocery).toBeUndefined();
  });

  test('retry after a failure imports once; notice hidden without a guest list', async () => {
    const env = makeEnv({ guest, failPost: true });
    await env.ctx.run();
    expect(env.ctx.S.ggImportFailed).toBe(true);
    expect(env.store['fm_guest_grocery_import:u1']).toBeUndefined();
    expect(app).toMatch(/if \(!S\.ggImportFailed \|\| !ggHasSaved\(\)\) return ''/);
  });

  test('skips when the account already holds the same list', async () => {
    const items = makeEnv({ guest }).ctx.items();
    const env = makeEnv({ guest, lists: [{ id: 9, name: 'My grocery list', items }] });
    await env.ctx.run();
    expect(posts(env)).toHaveLength(0);
    expect(env.store['fm_guest_grocery_import:u1']).toBe('done');
  });

  test('no saved guest state means no import', async () => {
    const env = makeEnv({});
    expect(await env.ctx.run()).toBe(false);
    expect(env.calls).toHaveLength(0);
  });

  test('failure keeps the guest list, clears the mark and shows a retry', async () => {
    const env = makeEnv({ guest, failPost: true });
    await env.ctx.run();
    expect(env.store.fm_guest_grocery).toBeDefined();
    expect(env.store['fm_guest_grocery_import:u1']).toBeUndefined();
    expect(env.ctx.S.ggImportFailed).toBe(true);
    expect(app).toContain('id="gg-import-retry"');
    expect(app).toContain('We could not save your guest grocery list to your account yet. It is still on this device.');
  });

  test('boot imports before the shopping deep link', () => {
    const boot = app.indexOf('await importGuestGrocery()');
    expect(boot).toBeGreaterThan(-1);
    expect(boot).toBeLessThan(app.indexOf('// Deep link: /app.html#shopping opens the shopping list.'));
  });
});

describe('R3 manual list text', () => {
  const save = (app.match(/async function saveManualList[\s\S]*?\n\}/) || [''])[0];
  test('whitespace-only lines are trimmed away before the empty check', () => {
    expect(save).toContain(".split('\\n').map(line => line.trim()).filter(Boolean)");
    expect(save.indexOf('Add at least one item')).toBeLessThan(save.indexOf('const items'));
  });

  test('renderers decode entities before escaping, so typed markup shows literally and cannot run', () => {
    const vm = require('vm');
    const ctx = {};
    vm.createContext(ctx);
    const esc = (app.match(/function escapeHtml[\s\S]*?\n\}/) || [''])[0];
    const st = (app.match(/function shopText[\s\S]*?\n\}/) || [''])[0];
    vm.runInContext(esc + '\n' + st + '\nthis.out = (s) => escapeHtml(shopText(s));', ctx);
    const out = ctx.out('&lt;script&gt;alert(4)&lt;/script&gt;');
    expect(out).toBe('&lt;script&gt;alert(4)&lt;/script&gt;');
    expect(out).not.toContain('<');
    expect(ctx.out('&#96;x&#96;')).toBe('`x`');
    expect(app).toContain('escapeHtml(shopText(item.name))');
    expect(app).toContain('escapeHtml(shopText(list.name))');
  });

  test('server stores shopping list text as entities for POST and PATCH only', () => {
    const api = fs.readFileSync(path.join(__dirname, 'api_server.js'), 'utf8');
    expect(api.match(/stripNames\(entityNames\(req\.body \|\| \{\}\)\)/g)).toHaveLength(2);
    const { stripNames } = require('./lib/strip-markup');
    expect(stripNames('<script>')).toBe('script');
  });
});

describe('R3 guest copy', () => {
  test('first sentence matches the button, old sentence gone', () => {
    expect(app).toContain('Saved on this device until you create a free account. A free account keeps your lists across devices');
    expect(app).not.toContain('Your list stays on this device.');
  });
  test('import code has no em or en dashes', () => {
    const imp = app.slice(app.indexOf('const GG_IMPORT_NAME'), app.indexOf('// ── SHOPPING LISTS ──'));
    expect(imp).not.toMatch(/[–—]/);
  });
});
