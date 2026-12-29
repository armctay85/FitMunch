'use strict';

/**
 * fm-ff7 fast-follow lock: pricing mobile hero uncropped (rendered), coach branding gate (402),
 * practice-name box shows the stored value, stray angle brackets kept as text, portal header
 * practice name, 320px invite badge wraps (rendered). Postgres is mocked.
 */
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { Pool } = require('pg');

process.env.DATABASE_URL = 'postgres://test:test@localhost:5432/test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';

const app = require('./server.js');
const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');
const PT = '11111111-1111-4111-8111-111111111111';

afterEach(() => { jest.restoreAllMocks(); });

describe('coach branding tier gate', () => {
  const jwt = require('jsonwebtoken');
  const token = () => jwt.sign({ userId: PT, email: 'pt@example.com', name: 'Sam', role: 'pt' }, process.env.JWT_SECRET);
  const mock = (settings, saved) => jest.spyOn(Pool.prototype, 'query').mockImplementation(async (arg, params = []) => {
    const sql = String(arg && arg.text ? arg.text : arg);
    if (/SELECT role FROM users/i.test(sql)) return { rows: [{ role: 'pt' }] };
    if (/SELECT settings FROM users/i.test(sql)) return { rows: [{ settings }] };
    if (/INSERT INTO coach_branding/i.test(sql)) saved.push(params[1]);
    return { rows: [], rowCount: 1 };
  });
  const put = (name) => request(app).put('/api/coach/branding').set('Authorization', 'Bearer ' + token())
    .send({ practiceName: name, accent: '#1f9d4a' });

  it('returns 402 COACH_TIER_INACTIVE for cancelled and unknown tiers and stores nothing', async () => {
    for (const tier of ['cancelled', null]) {
      const saved = [];
      mock({ coach: { plan: 'coach-39', tier } }, saved);
      const res = await put('Studio One');
      expect(res.status).toBe(402);
      expect(res.body.code).toBe('COACH_TIER_INACTIVE');
      expect(res.body.error).toMatch(/not active/);
      expect(saved).toEqual([]);
      jest.restoreAllMocks();
    }
  });

  it('allows trial, active and accounts with no Coach plan', async () => {
    for (const settings of [{ coach: { plan: 'coach-79', tier: 'trial' } }, { coach: { plan: 'coach-39', tier: 'active' } }, {}]) {
      const saved = [];
      mock(settings, saved);
      const res = await put('Studio One');
      expect(res.status).toBe(200);
      expect(saved).toEqual(['Studio One']);
      jest.restoreAllMocks();
    }
  });

  it('keeps stray angle brackets as text and still strips tags and scripts', async () => {
    const { safePracticeName } = require('./lib/coach-store');
    expect(safePracticeName('a < b > c')).toBe('a < b > c');
    expect(safePracticeName('Fit > Fat')).toBe('Fit > Fat');
    expect(safePracticeName('<b>Studio</b> One')).toBe('Studio One');
    expect(safePracticeName('<script>alert(1)</script>Gym')).toBe('alert(1)Gym');
    expect(safePracticeName('<<b>script>x')).not.toMatch(/<\s*\/?script/i);
    expect(safePracticeName('<img src=x>')).toBeNull();
    const saved = [];
    mock({}, saved);
    const res = await put('a < b > c');
    expect(res.status).toBe(200);
    expect(res.body.branding.practiceName).toBe('a < b > c');
    expect(saved).toEqual(['a < b > c']);
  });
});

describe('static wiring', () => {
  it('the coach page shows the stored name and the tier message', () => {
    const js = read('public/js/fm-coach.js');
    expect(js).toMatch(/\$\('coach-practice'\)\.value = data\.branding\.practiceName/);
    expect(read('coach-api.js')).toMatch(/COACH_TIER_INACTIVE|tierGate\.code/);
  });
  it('the portal header prefers the practice name', () => {
    const html = read('public/app.html');
    expect(html).toMatch(/'Managed by ' \+ \(\(typeof r\.pt\.practiceName === 'string' && r\.pt\.practiceName\.trim\(\)\) \|\| r\.pt\.name\)/);
  });
  it('added files are ASCII only', () => {
    expect(/[^\x00-\x7f]/.test(read('test_fm_ff7.js'))).toBe(false);
  });
});

// Rendered checks (real browser, same guard style as test_home_hero_rendered.js).
let chromium = null;
try { ({ chromium } = require('playwright-core')); } catch (_) { chromium = null; }
const executablePath = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  .filter(Boolean).find((p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } });
const inCI = !!process.env.CI && process.env.CI !== 'false';
if (inCI && !(chromium && executablePath)) {
  describe('fm-ff7 rendered (CI)', () => { it('can launch a browser', () => { throw new Error('test_fm_ff7.js cannot run in CI: no browser'); }); });
}
const maybe = chromium && executablePath ? describe : describe.skip;

maybe('fm-ff7 rendered', () => {
  jest.setTimeout(120000);
  let server; let browser; let base;
  beforeAll(async () => {
    const express = require('express');
    const web = express();
    web.get('/api/pricing/config', (_q, r) => r.json({ premiumAnnual: true, premiumMonthlyAmount: 19.99, premiumAmount: 'A$19.99', premiumMonthly: 'A$19.99 a month', premiumAnnualLabel: 'A$149.99 a year', freeAiMonthly: 5 }));
    web.get('/api/clients/invite/:t', (_q, r) => r.json({ valid: true, ptName: 'Sam', practiceName: 'The Very Long Named Strength and Conditioning Practice Pty', branding: null }));
    web.use('/api', (_q, r) => r.json({}));
    web.use(express.static(path.join(__dirname, 'public')));
    await new Promise((r) => { server = web.listen(0, '127.0.0.1', r); });
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
  });
  afterAll(async () => { if (browser) await browser.close(); if (server) await new Promise((r) => server.close(r)); });

  for (const [w, h] of [[390, 844], [430, 932], [320, 700]]) {
    it(`/pricing at ${w}: hero image uncropped, yearly toggle visible and above y=1240`, async () => {
      const ctx = await browser.newContext({ viewport: { width: w, height: h } });
      await ctx.route(/^(?!http:\/\/127\.0\.0\.1).*/, (r) => r.abort());
      const p = await ctx.newPage();
      await p.goto(`${base}/pricing.html`);
      await p.waitForFunction(() => { const i = document.querySelector('.hero-app'); return i && i.complete && i.naturalWidth > 0; });
      await p.waitForFunction(() => !document.getElementById('billing-toggle').hidden);
      const m = await p.evaluate(() => {
        const img = document.querySelector('.hero-app');
        const r = img.getBoundingClientRect();
        return { ratio: r.width / r.height, nat: img.naturalWidth / img.naturalHeight, fit: getComputedStyle(img).objectFit, toggle: document.getElementById('billing-toggle').getBoundingClientRect().top + scrollY, overflow: document.documentElement.scrollWidth > innerWidth };
      });
      expect(Math.abs(m.ratio - m.nat) / m.nat).toBeLessThan(0.01);
      expect(m.fit).toBe('contain');
      expect(m.overflow).toBe(false);
      if (w === 390) expect(m.toggle).toBeLessThanOrEqual(1280);
      else expect(m.toggle).toBeLessThanOrEqual(w === 430 ? 1310 : 1370);
      await ctx.close();
    });
  }

  it('/pricing at 390: photo 3:2 uncropped, app screen below it, no overlap, inside viewport', async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.route(/^(?!http:\/\/127\.0\.0\.1).*/, (r) => r.abort());
    const p = await ctx.newPage();
    await p.goto(`${base}/pricing.html`);
    await p.waitForFunction(() => { const i = document.querySelector('.hero-app'); return i && i.complete && i.naturalWidth > 0; });
    const m = await p.evaluate(() => {
      const R = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      return { food: R('.hero-food'), app: R('.hero-app'), vw: innerWidth };
    });
    expect(Math.abs(m.food.w / m.food.h - 1.5) / 1.5).toBeLessThan(0.02);
    const hit = m.food.l < m.app.r && m.app.l < m.food.r && m.food.t < m.app.b && m.app.t < m.food.b;
    expect(hit).toBe(false);
    for (const k of ['food', 'app']) { expect(m[k].l).toBeGreaterThanOrEqual(0); expect(m[k].r).toBeLessThanOrEqual(m.vw); }
    await ctx.close();
  });

  it('/login at 320: invite badge wraps to at most two lines, no ellipsis, inside the card', async () => {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 700 } });
    await ctx.route(/^(?!http:\/\/127\.0\.0\.1).*/, (r) => r.abort());
    const p = await ctx.newPage();
    await p.goto(`${base}/login.html?invite=abc123`);
    await p.waitForSelector('#invite-brand:not([hidden])');
    const m = await p.evaluate(() => {
      const pill = document.getElementById('invite-brand-pill');
      const r = pill.getBoundingClientRect();
      const cs = getComputedStyle(pill);
      const lh = parseFloat(cs.lineHeight);
      const inner = r.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - 2;
      const card = pill.closest('.card, .auth-card, main, body').getBoundingClientRect();
      return { lines: Math.round(inner / lh), overflowX: pill.scrollWidth > pill.clientWidth, ellipsis: cs.textOverflow, right: r.right, cardRight: card.right, page: document.documentElement.scrollWidth > innerWidth };
    });
    expect(m.lines).toBeLessThanOrEqual(2);
    expect(m.overflowX).toBe(false);
    expect(m.ellipsis).not.toBe('ellipsis');
    expect(m.right).toBeLessThanOrEqual(m.cardRight + 0.5);
    expect(m.page).toBe(false);
    await ctx.close();
  });
});
