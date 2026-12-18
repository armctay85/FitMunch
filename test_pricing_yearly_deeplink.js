'use strict';
// /pricing.html?billing=annual opens on Yearly once the config says yearly is on offer.
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const HTML = fs.readFileSync(path.join(__dirname, 'public/pricing.html'), 'utf8');
const CFG = {
  success: true, premiumAnnual: true, premiumMonthly: 'A$19.99 a month', premiumAmount: 'A$19.99',
  premiumAnnualLabel: 'A$149.99 a year', premiumMonthlyAmount: '19.99', freeAiMonthly: 5,
};
const tick = () => new Promise((r) => setTimeout(r, 20));

async function load(query, cfg) {
  const dom = new JSDOM(HTML, {
    url: 'https://www.fitmunch.com.au/pricing.html' + query,
    runScripts: 'dangerously',
    beforeParse(w) {
      w.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve(cfg) });
    },
  });
  await tick(); await tick();
  return dom.window.document;
}
const text = (d, id) => d.getElementById(id).textContent;
const pressed = (d, mode) => d.querySelector('button[data-billing="' + mode + '"]').getAttribute('aria-pressed');

function expectYearly(d) {
  expect(pressed(d, 'annual')).toBe('true');
  expect(pressed(d, 'monthly')).toBe('false');
  expect(d.querySelector('button[data-billing="annual"]').className).toContain('fm-btn-leaf');
  expect(text(d, 'premium-price')).toContain('A$149.99');
  expect(text(d, 'premium-price')).toContain('a year');
  ['premium-hero-price', 'premium-compare-price'].forEach((id) => expect(text(d, id)).toBe('A$149.99 a year'));
  expect(text(d, 'premium-trial-note')).toContain('then A$149.99 a year');
  ['premium-trial-note', 'premium-trial-compare', 'hero-reused-charge', 'faq-reused-charge', 'terms-reused-charge', 'premium-price']
    .forEach((id) => expect(text(d, id)).not.toContain('A$19.99'));
  expect(text(d, 'premium-trial-compare')).toContain('A$149.99');
  ['hero-reused-charge', 'faq-reused-charge', 'terms-reused-charge'].forEach((id) => expect(text(d, id)).toContain('A$149.99'));
  const links = d.querySelectorAll('a[data-fm-plan="premium"]');
  expect(links.length).toBeGreaterThan(0);
  links.forEach((a) => expect(a.getAttribute('href')).toContain('billing=annual'));
}

describe('pricing ?billing=annual', () => {
  test('selects Yearly through setBilling when yearly is available', async () => {
    expectYearly(await load('?billing=annual', CFG));
  });

  test('without the query monthly stays selected', async () => {
    const d = await load('', CFG);
    expect(pressed(d, 'monthly')).toBe('true');
    expect(pressed(d, 'annual')).toBe('false');
    expect(text(d, 'premium-hero-price')).toBe('A$19.99 a month');
    d.querySelectorAll('a[data-fm-plan="premium"]').forEach((a) => expect(a.getAttribute('href')).not.toContain('billing=annual'));
  });

  test('ignored when premiumAnnual is not true', async () => {
    const d = await load('?billing=annual', Object.assign({}, CFG, { premiumAnnual: false }));
    expect(d.getElementById('billing-toggle').hidden).toBe(true);
    expect(pressed(d, 'monthly')).toBe('true');
    expect(text(d, 'premium-trial-note')).toContain('A$19.99');
  });

  test('clicking Yearly then Monthly still works after a deep link', async () => {
    const d = await load('?billing=annual', CFG);
    d.querySelector('button[data-billing="monthly"]').click();
    expect(pressed(d, 'monthly')).toBe('true');
    expect(text(d, 'premium-compare-price')).toBe('A$19.99 a month');
    d.querySelector('button[data-billing="annual"]').click();
    expectYearly(d);
  });

  test('clicking Yearly without the query works', async () => {
    const d = await load('', CFG);
    d.querySelector('button[data-billing="annual"]').click();
    expectYearly(d);
  });

  test('deep link sits after the premiumAnnual guard', () => {
    const guard = HTML.indexOf('if (!cfg || cfg.premiumAnnual !== true) return;');
    const link = HTML.indexOf("get('billing') === 'annual'");
    expect(guard).toBeGreaterThan(0);
    expect(link).toBeGreaterThan(guard);
    expect(HTML.indexOf("getElementById('yearly-save')")).toBeGreaterThan(guard);
  });
});
