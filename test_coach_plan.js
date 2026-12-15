'use strict';

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const app = require('./server.js');
const coach = require('./lib/coach-plan');
const { CATALOGUE, priceEstimateNote } = require('./lib/public-specials-catalogue');
const store = require('./lib/coach-store');
const { encodeRgbPng } = require('./lib/coach-png');
const { decodePng } = require('./lib/coach-png');

function read(rel) {
  return fs.readFileSync(path.join(__dirname, rel), 'utf8');
}

function skuSet(plan) {
  const skus = new Set();
  for (const day of plan.days) {
    for (const meal of day.meals) {
      for (const ing of meal.ingredients) skus.add(ing.sku);
    }
  }
  return skus;
}

describe('Coach plan builder', () => {
  const base = { kcal: 2000, protein: 140, carbs: 180, fat: 60, householdSize: 1, storeId: 'woolworths', flags: [] };

  it('builds a 7-day plan and prices the chosen store from public specials', () => {
    const plan = coach.buildCoachPlan(base);
    expect(plan.dayCount).toBe(7);
    expect(plan.days.map((day) => day.day)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(skuSet(plan).has('chicken-breast-1kg')).toBe(true);
    for (const day of plan.days) {
      expect(day.kcal).toBeGreaterThan(1400);
      expect(day.kcal).toBeLessThan(2600);
      expect(day.meals.length).toBeGreaterThan(2);
    }
    expect(plan.shopping.lines.length).toBeGreaterThan(5);
    // Coach plans carry no prices, totals, specials, catalogue or store id.
    expect(Object.keys(plan.shopping)).toEqual(['lines']);
    for (const line of plan.shopping.lines) expect(Object.keys(line).sort()).toEqual(['aisle', 'amount', 'name', 'packs', 'unit']);
    expect(plan.priceNote).toBeUndefined();
    expect(plan.catalogue).toBeUndefined();
    expect(plan.storeId).toBeUndefined();
    expect(plan.dietitianLine).toBe('See a dietitian for medical nutrition.');
    expect(plan.honesty).not.toHaveProperty('paysSupermarket');
    expect(Object.keys(plan).filter((k) => /^pays/i.test(k))).toEqual([]);
    expect(plan.honesty.trolleyApi).toBe(false);
    expect(plan.honesty.ordersPlaced).toBe(false);
    expect(plan.honesty.pricesFrom).toBeUndefined();
  });

  it('drops animal foods for a vegan plan and scales the household list', () => {
    const vegan = coach.buildCoachPlan({ ...base, flags: ['vegan', 'nut-free'] });
    const skus = skuSet(vegan);
    for (const blocked of ['chicken-breast-1kg', 'eggs-12', 'greek-yoghurt-1kg', 'tuna-4pk', 'salmon-400g', 'beef-mince-500g', 'peanut-butter-375g', 'cheese-250g', 'milk-2l']) {
      expect(skus.has(blocked)).toBe(false);
    }
    const one = coach.buildCoachPlan(base);
    const two = coach.buildCoachPlan({ ...base, householdSize: 2 });
    const packs = (p) => p.shopping.lines.reduce((n, l) => n + (Number(l.packs) || 0), 0);
    expect(packs(two)).toBeGreaterThan(packs(one));
  });

  it('any store choice gives the same unpriced list with no store id', () => {
    const aldi = coach.buildCoachPlan({ ...base, storeId: 'aldi' });
    expect(aldi.shopping.storeId).toBeUndefined();
    expect(aldi.storeId).toBeUndefined();
    expect(JSON.stringify(aldi)).not.toMatch(/lineAud|unitAud|onSpecial|totalAud|totalCents|unpriced|au-public-specials|priced/);
  });

  it('reads adherence and targets from meal logs', () => {
    const now = new Date('2026-10-02T12:00:00.000Z');
    const logs = [];
    for (const ago of [0, 1, 2, 4]) {
      const date = new Date(now);
      date.setUTCDate(date.getUTCDate() - ago);
      logs.push(
        { date: date.toISOString(), calories: 500, protein: 30, carbs: 50, fat: 15 },
        { date: date.toISOString(), calories: 700, protein: 40, carbs: 70, fat: 20 },
        { date: date.toISOString(), calories: 600, protein: 35, carbs: 55, fat: 18 }
      );
    }
    const targets = coach.targetsFromLogs(logs, now);
    expect(targets.available).toBe(true);
    expect(targets).toMatchObject({ kcal: 1800, protein: 105, carbs: 175, fat: 53 });
    const adherence = coach.adherenceFromLogs(logs, { kcal: 1800, protein: 105, carbs: 175, fat: 53 }, now);
    expect(adherence.daysLogged).toBe(4);
    expect(adherence.windowDays).toBe(7);
    expect(adherence.avgKcal).toBe(1800);
    expect(coach.targetsFromLogs([], now).available).toBe(false);
  });

  it('moves a plan draft to sent, then viewed, and does not move backwards', () => {
    expect(coach.transitionPlanStatus('draft', 'send')).toBe('sent');
    expect(coach.transitionPlanStatus('sent', 'view')).toBe('viewed');
    expect(coach.transitionPlanStatus('viewed', 'send')).toBe('viewed');
    expect(coach.transitionPlanStatus('viewed', 'view')).toBe('viewed');
    expect(() => coach.transitionPlanStatus('draft', 'view')).toThrow(/not shared/i);
  });

  it('keeps the client-count gate open until part B sets a limit', () => {
    expect(coach.resolveCoachClientLimit({})).toBeNull();
    expect(coach.resolveCoachClientLimit({ coachClientLimit: null })).toBeNull();
    expect(coach.resolveCoachClientLimit({ coachClientLimit: 2 })).toBe(2);
    const open = coach.evaluateCoachClientGate({
      limit: null,
      clientId: 'new-client',
      rosterIds: ['a'],
    });
    expect(open.hook).toBe('coach.clientCountGate');
    expect(open.installed).toBe(false);
    expect(open.allowed).toBe(true);
    const blocked = coach.evaluateCoachClientGate({
      limit: 1,
      clientId: 'new-client',
      rosterIds: ['a'],
    });
    expect(blocked.installed).toBe(true);
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe('client_count_gate');
    const existing = coach.evaluateCoachClientGate({
      limit: 1,
      clientId: 'a',
      rosterIds: ['a'],
    });
    expect(existing.allowed).toBe(true);
  });

  it('round-trips a PNG logo into RGB pixels', () => {
    const rgb = Buffer.alloc(12);
    rgb[0] = 200;
    rgb[1] = 20;
    rgb[2] = 40;
    const png = encodeRgbPng(2, 2, rgb);
    const decoded = decodePng(png);
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(2);
    expect(decoded.rgb[0]).toBe(200);
    expect(decoded.rgb[1]).toBe(20);
    expect(decoded.rgb[2]).toBe(40);
  });
});

describe('Coach plan HTTP', () => {
  beforeEach(() => {
    store.resetMemory();
  });

  async function session() {
    const res = await request(app).post('/api/coach/preview-session').expect(200);
    return res.body.token;
  }

  function auth(token) {
    return { Authorization: `Bearer ${token}` };
  }

  it('lets a PT test account create, brand, send, and open a plan logged out', async () => {
    const token = await session();
    const clients = await request(app).get('/api/coach/clients').set(auth(token)).expect(200);
    expect(clients.body.clients[0].label).toBe('Client A');
    const targets = await request(app)
      .get(`/api/coach/clients/${clients.body.clients[0].id}/targets`)
      .set(auth(token))
      .expect(200);
    expect(targets.body.targets.available).toBe(true);
    expect(targets.body.targets.kcal).toBe(1800);

    const rgb = Buffer.alloc(8 * 8 * 3, 0);
    for (let i = 0; i < rgb.length; i += 3) {
      rgb[i] = 20;
      rgb[i + 1] = 140;
      rgb[i + 2] = 60;
    }
    const logo = `data:image/png;base64,${encodeRgbPng(8, 8, rgb).toString('base64')}`;
    await request(app)
      .put('/api/coach/branding')
      .set(auth(token))
      .send({ practiceName: 'Northside training', accent: '#14532d', logoDataUrl: logo })
      .expect(200);

    const created = await request(app)
      .post('/api/coach/plans')
      .set(auth(token))
      .send({
        clientId: clients.body.clients[0].id,
        kcal: targets.body.targets.kcal,
        protein: targets.body.targets.protein,
        carbs: targets.body.targets.carbs,
        fat: targets.body.targets.fat,
        flags: ['gluten-free'],
        householdSize: 2,
        storeId: 'coles',
        source: 'logs',
      })
      .expect(201);
    expect(created.body.plan.status).toBe('draft');
    // Real coach-api response and the saved row: no store, price, total, special or catalogue.
    const leak = (v) => JSON.stringify(v).match(/"(totalAud|totalCents|lineAud|unitAud|onSpecial|priced|unpricedCount|catalogue|pricesFrom|sourceKind|storeId|storeName|store)"|au-public-specials|\bw35\b|woolworths|\bcoles\b|\baldi\b/i);
    expect(leak(created.body)).toBeNull();
    const savedRow = await require('./lib/coach-store').getPlan(created.body.plan.id, created.body.plan.ptId);
    expect(leak(savedRow)).toBeNull();
    expect(created.body.plan.adherence.daysLogged).toBe(4);
    expect(created.body.gate.hook).toBe('coach.clientCountGate');
    expect(created.body.gate.installed).toBe(false);
    expect(created.body.plan.plan.shopping.storeName).toBeUndefined();
    expect(created.body.plan.storeId).toBeUndefined();
    expect(created.body.plan.plan.priceNote).toBe('Prices vary by store and week.');
    expect(created.body.plan.plan.catalogue).toBeUndefined();
    expect(JSON.stringify(created.body.plan.plan)).not.toContain('2026-08-25');
    expect(JSON.stringify(created.body.plan.plan)).not.toContain('w35');
    expect(created.body.plan.updatedAt).toBeTruthy();

    const sent = await request(app)
      .post(`/api/coach/plans/${created.body.plan.id}/send`)
      .set(auth(token))
      .expect(200);
    expect(sent.body.plan.status).toBe('sent');
    expect(sent.body.plan.sharePath).toMatch(/^\/c\//);

    const share = await request(app).get(sent.body.plan.sharePath).expect(200);
    expect(share.text).toContain('Northside training');
    expect(share.text).toContain('id="share-logo"');
    expect(share.text).toContain('Prices vary by store and week.');
    expect(share.text).not.toContain(priceEstimateNote(CATALOGUE));
    expect(share.text).not.toContain('2026-08-25');
    expect(share.text).toContain('See a dietitian for medical nutrition.');
    expect(share.text).toContain('Supermarket draft list');
    expect(share.text).not.toContain('Coles total');
    expect(share.headers['x-robots-tag']).toBe('noindex');

    const pdf = await request(app).get(`${sent.body.plan.sharePath}/pdf`).expect(200);
    expect(pdf.headers['content-type']).toMatch(/pdf/);
    const pdfText = pdf.body.toString('latin1');
    expect(pdfText.slice(0, 5)).toBe('%PDF-');
    expect(pdfText).toContain('Northside training');
    expect(pdfText).toContain('See a dietitian for medical nutrition.');
    expect(pdfText).toContain('Prices vary by store and week.');
    expect(pdfText).not.toContain(`dated ${CATALOGUE.validFrom} to ${CATALOGUE.validTo}`);
    expect(pdfText).not.toContain('Check prices at');
    expect(pdfText).not.toContain('checkout.');
    expect(pdfText).toContain('/Subtype /Image');

    const viewed = await request(app)
      .get(`/api/coach/plans/${created.body.plan.id}`)
      .set(auth(token))
      .expect(200);
    expect(viewed.body.plan.status).toBe('viewed');

    const again = await request(app)
      .post(`/api/coach/plans/${created.body.plan.id}/send`)
      .set(auth(token))
      .expect(200);
    expect(again.body.plan.status).toBe('viewed');
  });

  it('blocks a new client when the gate limit is installed and leaves billing alone', async () => {
    const token = await session();
    store.setClientLimit(store.PREVIEW_PT.id, 0);
    const blocked = await request(app)
      .post('/api/coach/plans')
      .set(auth(token))
      .send({ clientId: 'someone-new', kcal: 2000, protein: 140, carbs: 180, fat: 60 })
      .expect(403);
    expect(blocked.body.error).toBe('client_count_gate');
    expect(blocked.body.gate.installed).toBe(true);

    const existing = await request(app)
      .post('/api/coach/plans')
      .set(auth(token))
      .send({
        clientId: store.PREVIEW_CLIENT.id,
        kcal: 2000,
        protein: 140,
        carbs: 180,
        fat: 60,
        storeId: 'woolworths',
        householdSize: 1,
      })
      .expect(201);
    expect(existing.body.gate.allowed).toBe(true);

    store.setClientLimit(store.PREVIEW_PT.id, 8);
    const stranger = await request(app)
      .post('/api/coach/plans')
      .set(auth(token))
      .send({ clientId: 'someone-new', kcal: 2000, protein: 140, carbs: 180, fat: 60 })
      .expect(403);
    expect(stranger.body.error).toBe('not_your_client');
  });

  it('serves the builder from the trainer dashboard without touching shopper or the homepage', async () => {
    const page = await request(app).get('/coach').expect(200);
    expect(page.text).toContain('Coach plan builder');
    expect(page.text).not.toContain('id="coach-form"');
    expect(page.text).toContain('id="coach-preview"');
    expect(page.text).toContain('data-fm-price="coach39Amount"');
    expect(page.text).toContain('data-fm-price="coach79Amount"');
    expect(page.text).toContain('data-fm-price="coach39Amount">A$39');
    expect(page.text).toContain('data-fm-price="coach79Amount">A$79');
    expect(page.text).toContain('data-fm-price="coach39Monthly">A$39 a month');
    expect(page.text).toContain('data-fm-price="coach79Monthly">A$79 a month');
    expect(read('public/js/fm-coach.js')).toContain("api('/api/coach/preview-session'");
    expect(read('public/js/fm-coach.js')).toContain('id="coach-form"');
    expect(read('public/js/fm-coach.js')).toContain('value="fish-free"');
    expect(read('public/css/fm-coach.css')).toContain('[hidden]{display:none!important}');
    expect(page.text).not.toContain('Prices vary by store and week.');
    expect(page.text).not.toContain('Estimated from public catalogue specials');
    expect(read('public/js/fm-coach.js').split('Prices vary by store and week.').length - 1).toBe(1);
    expect(page.text).not.toContain('Client count gate: open.');
    expect(page.text).toContain('See a dietitian for medical nutrition.');
    expect(page.text).toContain('The trainer gets a meal plan for that client, a draft supermarket list, and a share link or PDF.');
    expect(page.text).toContain('How Coach works');
    expect(page.text).toContain('Sample plan');
    expect(page.text).toContain('src="/assets/coach-plan-client-a.webp"');
    expect(page.text).toMatch(/<img[^>]*width="\d+"[^>]*height="\d+"/);
    expect(page.text).toContain('The Coach plan builder: client targets, a 7-day meal plan and a draft supermarket list.');
    expect(page.text).not.toMatch(/\b(testimonial|customers say|rated|stars)\b/i);
    expect(read('public/app.html')).toContain("location.href='/coach'");
    expect(read('public/app.html')).toContain('Coach plans');
    expect(read('lib/db-migrate.js')).toContain('CREATE TABLE IF NOT EXISTS coach_plans');
    expect(read('lib/coach-plan.js')).not.toMatch(/require\(['"]stripe['"]\)/);
    expect(read('coach-api.js')).not.toMatch(/require\(['"]stripe['"]\)/);
    const home = await request(app).get('/').expect(200);
    expect(home.text).toContain('<h2>Your week of meals, planned to your macros.</h2>');
    await request(app).get('/shopper').expect(301).expect('Location', '/app.html#shopping');
  });
});
