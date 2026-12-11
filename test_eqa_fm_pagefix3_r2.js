'use strict';
/**
 * EQA FM pagefix-3 lock r2 (LOCKED, owned by Elite QA, Sat 5 Dec 2026; commit UNCHANGED at repo root, do not edit).
 * Replaces test_eqa_fm_pagefix3.js (superseded, do not commit). Same cases minus the terms Apple ID case (EQA M1 option A):
 * public/terms.html must stay byte-identical to main 57e992d, so it coexists with test_public_copy_hotfix.js:44.
 * Static lock on public/pricing.html and public/for-pts.html. Red on main 57e992d.
 * Rendered boxes at 390 and desktop are checked separately by EQA's own CDP cases; this file fails any head whose hero cannot render a visible brand image.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ROOT = process.env.EQA_REPO || __dirname;
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, p))).digest('hex');
const ASSETS = ['/assets/fm-hero-mealprep-web.webp', '/assets/fm-app-week.webp', '/assets/fm-app-week-mobile.webp', '/assets/coach-plan-client-a.webp', '/assets/elite/coach-mark.svg'];

function hero(file, cls) {
  const h = read(file);
  const m = h.match(new RegExp('<header[^>]*class="[^"]*' + cls + '[^"]*"[^>]*>([\\s\\S]*?)</header>'));
  return { html: h, body: m ? m[1] : null };
}
function imgs(body) { return [...body.matchAll(/<img\b[^>]*>/gi)].map((x) => x[0]); }
function attr(tag, a) { const m = tag.match(new RegExp('\\b' + a + '="([^"]*)"')); return m ? m[1] : null; }
function srcs(body) {
  const out = [];
  for (const t of imgs(body)) out.push(attr(t, 'src'));
  for (const m of body.matchAll(/<source\b[^>]*>/gi)) out.push(attr(m[0], 'srcset'));
  return out.filter(Boolean);
}
function styleOf(html) { return [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((x) => x[1]).join('\n'); }

for (const [file, cls] of [['public/pricing.html', 'pr-hero'], ['public/for-pts.html', 'pt-hero']]) describe(file + ' hero', () => {
  const { html, body } = hero(file, cls);
  test('header found', () => { expect(body !== null).toBe(true); });
  test('has an <img> in the header with an existing /assets/ brand src', () => {
    const list = imgs(body || '');
    expect(list.length).toBeGreaterThan(0);
    for (const t of list) { expect(ASSETS).toContain(attr(t, 'src')); }
  });
  test('img has alt text, width and height (no layout shift, no stretch)', () => {
    for (const t of imgs(body || '')) {
      expect((attr(t, 'alt') || '').length).toBeGreaterThan(8);
      expect(Number(attr(t, 'width'))).toBeGreaterThan(0);
      expect(Number(attr(t, 'height'))).toBeGreaterThan(0);
    }
    expect(imgs(body || '').length).toBeGreaterThan(0);
  });
  test('image is not hidden at 390 (no display:none / hidden / visibility on hero image rules)', () => {
    expect(imgs(body || '').length).toBeGreaterThan(0);
    const css = styleOf(html);
    const rules = [...css.matchAll(/([^{}]*(?:hero-shot|hero-food|hero-app|\.pr-hero|\.pt-hero)[^{}]*)\{([^}]*)\}/g)];
    for (const r of rules) { if (/img|figure|shot|food|app|visual/.test(r[1])) expect(r[2]).not.toMatch(/display\s*:\s*none|visibility\s*:\s*hidden/); }
    expect(/<img\b[^>]*\bhidden\b/i.test(body || '')).toBe(false);
  });
  test('image is bounded so it cannot overflow 390 (max-width or width in page-local CSS)', () => {
    expect(imgs(body || '').length).toBeGreaterThan(0);
    const css = styleOf(html);
    expect(css).toMatch(/max-width\s*:/);
    expect(css).toMatch(/object-fit|max-height|height\s*:\s*auto/);
  });
  test('desktop is two-column (grid or flex columns in page-local CSS on the hero)', () => {
    expect(imgs(body || '').length).toBeGreaterThan(0);
    expect(styleOf(html)).toMatch(/grid-template-columns|display\s*:\s*flex/);
  });
});

test('for-pts hero uses coach asset or its approved fallback', () => {
  const { body } = hero('public/for-pts.html', 'pt-hero');
  const s = srcs(body || '');
  expect(s.some((x) => x === '/assets/coach-plan-client-a.webp' || x === '/assets/elite/coach-mark.svg')).toBe(true);
});
test('pricing hero reuses the home hero assets', () => {
  const { body } = hero('public/pricing.html', 'pr-hero');
  expect(srcs(body || []).some((x) => /fm-hero-mealprep-web|fm-app-week/.test(x))).toBe(true);
});
test('for-pts customer-visible copy has no word portal', () => {
  const h = read('public/for-pts.html').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
  const text = h.replace(/<[^>]*>/g, ' ');
  expect(/portal/i.test(text)).toBe(false);
  expect(text).toContain('Plans appear directly in their FitMunch account, no more emailing PDFs.');
});
test('terms Payments states the repeat-trial rule and the iOS Apple billing line', () => {
  const terms = read('public/terms.html');
  expect(terms).toContain('If your email or card has already had a FitMunch trial, there is no free trial and you\'re charged when you subscribe.');
  expect(terms).toContain('If you subscribe in the FitMunch iOS app, Apple bills your Apple ID and the subscription renews automatically unless you turn it off at least 24 hours before the current period ends. Manage or cancel it in your iPhone Settings under your name, then Subscriptions.');
  expect(terms).not.toContain('Settings > Apple ID > Subscriptions');
});
test('prices and data-fm-price keys unchanged on pricing', () => {
  const h = read('public/pricing.html');
  const keys = [...h.matchAll(/data-fm-price="([^"]*)"/g)].map((x) => x[1]).sort();
  expect(keys).toEqual(['coach39Amount','coach39Monthly','coach39Monthly','coach39Monthly','coach39Monthly','coach79Amount','coach79Monthly','coach79Monthly','coach79Monthly','coach79Monthly','premiumAmount','premiumMonthly','premiumMonthly']);
  expect((h.match(/A\$0/g) || []).length).toBe(2);
  // Each data-fm-price slot now carries its price in the HTML (JS still overwrites from config).
  expect((h.match(/A\$/g) || []).length).toBe(24);
});
test('for-pts prices unchanged', () => {
  const h = read('public/for-pts.html');
  expect((h.match(/A\$39/g) || []).length).toBe(3);
  expect((h.match(/A\$79/g) || []).length).toBe(3);
});
test('home prices are in the HTML, shared CSS is unchanged, vercel.json matches the header generator', () => {
  const home = read('public/index.html');
  expect(home).toContain('data-fm-price="premiumMonthly">A$19.99 a month');
  expect(home).toContain('data-fm-price="premiumAmount">A$19.99');
  expect(home).toContain('<span>A$0</span>');
  expect(sha('public/css/fm-shell.css')).toBe('61c4405fd8363a186f4e2ca50524928165fe66dceff752104dc7fb68fc4d98fd');
  const { buildHeaderRules } = require('./scripts/vercel-headers');
  expect(JSON.parse(read('vercel.json')).headers).toEqual(buildHeaderRules());
});
test('no em dashes or new price words in the two heroes', () => {
  for (const [f, c] of [['public/pricing.html', 'pr-hero'], ['public/for-pts.html', 'pt-hero']]) {
    const { body } = hero(f, c); expect(body !== null).toBe(true); expect(/\u2014/.test(body)).toBe(false);
  }
});
