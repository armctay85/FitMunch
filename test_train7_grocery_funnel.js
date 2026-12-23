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
