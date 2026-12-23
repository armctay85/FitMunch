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
    const link = index.indexOf('href="/grocery-meal-planner"');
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
    expect(step2).toContain('href="/grocery-meal-planner"');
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
