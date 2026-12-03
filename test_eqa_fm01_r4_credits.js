/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA LOCKED (staged 2 Dec 2026 AEDT, Elite QA). FM-01 r4: the credit redesign. Commit UNCHANGED at repo root together with
 * eqa_fm01_r4_fakepg.js, eqa_fm01_r4_client.js and test_eqa_fm01_r4_client.js, plus the r3 and r3b lock files (see README-lock.md).
 * Runs the REAL lib/ai-usage.js (the usage ledger, free tier 10 a month) and the real meal-planner router against ONE fake Postgres
 * (eqa_fm01_r4_fakepg.js). Credits are read from the ledger rows, never from test doubles. "Another instance" = a freshly loaded router.
 * Contract this lock fixes (all through POST /api/meal-plan/generate and GET /api/meal-plan/jobs/:id, r3 shapes unchanged):
 *   M1  The ledger moves ONLY when an AI week is delivered. At the instant response, while a job is pending, and after a builder or
 *       failed or partial week, net credits are 0. After an AI week is handed over it is exactly +1, however often it is read, from any instance.
 *       Behaviour must not depend on the shape of the usage module: the same scenarios run with the real module and with the real module
 *       minus previewAiAllowance, and must give the same result. Any body that says source 'builder' (or the "didn't use an AI credit" notice)
 *       needs ledger delta 0 at that moment; any body that says source 'ai' needs delta 1; a numeric remaining equals 10 minus ledger used.
 *   M2  A pending job past its deadline plus a margin is finished by the next GET (any instance) as a 7-day builder week with the basic
 *       notice. No charge, or exactly one refund if anything had been reserved. Repeated GETs, and the original instance finishing later,
 *       never refund twice. A late poll of a delivered AI week still gets that week, charged once.
 *   M3  A failed or slow table CREATE (or any job-store failure) never switches the store off for good. With the store down at generate
 *       time, no AI job runs without a written row (or the response is a defined basic-only fallback: no provider call, no charge, no dead job id).
 *       After recovery the next job is written, another instance finds it (never 404 for a charged week).
 *   M4  Repeat taps within the job window (same instance, another instance after a reload, three at once) never cost more than one credit,
 *       reuse the same job or replace it (the newest id ends AI, an older one is not charged), and a repeat tap at 9 of 10 is not refused.
 *   S10 A job-store error when an AI week is handed over must not charge. After recovery the hand-over charges exactly once.
 * Timing scaled: MEAL_PLAN_DAY_ATTEMPT_MS 1000 / MEAL_PLAN_JOB_DEADLINE_MS 2500 (legacy ATTEMPT 1000 / BUDGET 2500 also set).
 * Case names: M1-*, M2-*, M3-*, M4-*, S10-*; G-* are guards that a correct r3 build already meets (they must stay green).
 */
const mockSent = [];
const mockPending = new Set();
let mockFastMs = 30;
let mockPlan = {};
let mockMode = 'ok';
let mockUsageShape = 'real'; // 'real' | 'standin' (real module with previewAiAllowance removed)
const mockDayHits = {};
const MOCK_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
function mockDay(day) {
  const meal = (name, ingredients, kcal) => ({ name, ingredients, calories: kcal, protein: Math.round(kcal * 0.25 / 4), carbs: Math.round(kcal * 0.45 / 4), fat: Math.round(kcal * 0.3 / 9) });
  return { planName: 'EQA AI day', summary: 'EQA fake provider day', days: [{ day, meals: {
    breakfast: meal('EQA Banana rice porridge', [{ item: 'White rice', qty: '150g' }, { item: 'Banana', qty: '1' }], 500),
    lunch: meal('EQA Chickpea potato bowl', [{ item: 'Chickpeas', qty: '150g' }, { item: 'Potato', qty: '200g' }], 600),
    dinner: meal('EQA Lentil rice curry', [{ item: 'Lentils', qty: '200g' }, { item: 'Brown rice', qty: '150g' }], 700),
    snack: meal('EQA Apple rice cakes', [{ item: 'Apple', qty: '1' }, { item: 'Rice cakes', qty: '20g' }], 200),
  } }] };
}
jest.mock('https', () => {
  const actual = jest.requireActual('https');
  return {
    ...actual,
    request: (opts, onRes) => {
      const { EventEmitter } = require('events');
      const req = new EventEmitter();
      let body = ''; let timer = null;
      req.write = (c) => { body += c; };
      req.setTimeout = () => req;
      req.destroy = () => { if (timer) clearTimeout(timer); mockPending.delete(req); };
      req.end = () => {
        let parsed = {};
        try { parsed = JSON.parse(body); } catch (_) {}
        mockSent.push({ host: opts.hostname, body: parsed });
        const txt = JSON.stringify(parsed.messages || '');
        const m = txt.match(/for (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) only/) || txt.match(/\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/);
        const dayName = m ? m[1] : 'Monday';
        let act = mockMode;
        const n = (mockDayHits[dayName] = (mockDayHits[dayName] || 0) + 1);
        const seq = mockPlan[dayName];
        if (seq) act = seq[Math.min(n, seq.length) - 1];
        if (act === 'hang') { mockPending.add(req); return; }
        if (act === 'err' || act === '429') {
          const code = act === '429' ? 429 : 500;
          timer = setTimeout(() => { const res = new EventEmitter(); res.statusCode = code; res.headers = {}; onRes(res); res.emit('data', JSON.stringify({ error: { message: 'eqa ' + code } })); res.emit('end'); }, 20);
          return;
        }
        timer = setTimeout(() => {
          const res = new EventEmitter(); res.statusCode = 200; res.headers = {};
          onRes(res);
          res.emit('data', JSON.stringify({ choices: [{ message: { content: JSON.stringify(mockDay(dayName)) } }], usage: { prompt_tokens: 300, completion_tokens: 900 } }));
          res.emit('end');
        }, mockFastMs);
      };
      return req;
    },
  };
});
jest.mock('pg', () => require('./eqa_fm01_r4_fakepg.js').pg());
// The usage module is the REAL lib/ai-usage.js (loaded per instance below). Only a shape probe is patched in: in 'standin' shape previewAiAllowance reads as undefined,
// the way the r3 test doubles lacked it, so a code branch that keys on that shape behaves differently from the real module and M1-d fails.
jest.mock('./server/storage.js', () => {
  const actual = jest.requireActual('./server/storage.js');
  return {
    ...actual,
    getUserById: jest.fn(async () => ({ id: 'u1', email: 'eqa@example.com', subscriptionTier: 'free', settings: { aiDataConsent: true } })),
    effectiveTier: () => 'free',
    getProfile: jest.fn(async () => ({})),
    createOrUpdateProfile: jest.fn(async () => {}),
    mergeProfileFilters: jest.fn(async () => {}),
    getMealLogsForPeriod: jest.fn(async () => []),
    getRecentWorkouts: jest.fn(async () => []),
    getProgressHistory: jest.fn(async () => []),
    getWorkoutLogsForPeriod: jest.fn(async () => []),
  };
});

const SAVED = {};
const ENV = ['XAI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GROK_CHAT_MODEL', 'MEAL_PLAN_ATTEMPT_MS', 'MEAL_PLAN_BUDGET_MS', 'MEAL_PLAN_DAY_ATTEMPT_MS', 'MEAL_PLAN_JOB_DEADLINE_MS', 'DATABASE_URL', 'JWT_SECRET', 'AI_FREE_MONTHLY_LIMIT', 'SMOKE_ACCOUNT_IDS'];
for (const k of ENV) SAVED[k] = process.env[k];
process.env.XAI_API_KEY = 'eqa-fake-key-not-real';
delete process.env.OPENAI_API_KEY; delete process.env.ANTHROPIC_API_KEY; delete process.env.GROK_CHAT_MODEL; delete process.env.AI_FREE_MONTHLY_LIMIT; delete process.env.SMOKE_ACCOUNT_IDS;
process.env.MEAL_PLAN_ATTEMPT_MS = '1000'; process.env.MEAL_PLAN_DAY_ATTEMPT_MS = '1000';
process.env.MEAL_PLAN_BUDGET_MS = '2500'; process.env.MEAL_PLAN_JOB_DEADLINE_MS = '2500';
process.env.DATABASE_URL = 'postgres://eqa-fake/never-used';
process.env.JWT_SECRET = SAVED.JWT_SECRET || 'fitmunch-dev-secret';
afterAll(() => { for (const [k, v] of Object.entries(SAVED)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const fake = require('./eqa_fm01_r4_fakepg.js');

const PRIOR = 3; const LIMIT = 10;
let userN = 0;
function newUser(prior = PRIOR) {
  userN += 1;
  const id = `00000000-0000-4000-8000-${String(Date.now() % 1e6).padStart(6, '0')}${String(userN).padStart(6, '0')}`;
  if (prior) fake.seedUsage(id, prior);
  return { id, prior, auth: `Bearer ${jwt.sign({ userId: id }, process.env.JWT_SECRET)}` };
}
const used = (u) => fake.ledgerUsed(u.id);
const delta = (u) => used(u) - u.prior;
function clearRepoCache() {
  const root = __dirname + path.sep;
  for (const k of Object.keys(require.cache)) {
    if (k.startsWith(root) && !k.includes('node_modules') && !/[\\/](test_|eqa_)/.test(k)) delete require.cache[k];
  }
}
function patchShape(usage) {
  const d = Object.getOwnPropertyDescriptor(usage, 'previewAiAllowance');
  if (!d || d.get) return;
  const real = d.value;
  Object.defineProperty(usage, 'previewAiAllowance', { configurable: true, enumerable: true, get() { return mockUsageShape === 'standin' ? undefined : real; } });
}
function instance() {
  let router;
  const load = () => { patchShape(require('./lib/ai-usage')); router = require('./meal-planner'); };
  if (typeof jest.isolateModules === 'function') jest.isolateModules(load);
  else { clearRepoCache(); load(); }
  const app = express(); app.use(express.json({ limit: '1mb' })); app.use('/api/meal-plan', router);
  return app;
}
const BODY = { goal: 'maintain', days: 7, calories: 2000, protein: 120, dietary: [] };
const gen = (app, u, body = BODY) => request(app).post('/api/meal-plan/generate').set('Authorization', u.auth).send(body);
const job = (app, u, id) => request(app).get('/api/meal-plan/jobs/' + encodeURIComponent(id)).set('Authorization', u ? u.auth : '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jobId = (res) => (res && res.body && res.body.job && typeof res.body.job.id === 'string' ? res.body.job.id : null);
const xai = () => mockSent.filter((s) => s.host === 'api.x.ai').length;
const planDays = (b) => (b && b.plan && Array.isArray(b.plan.days) ? b.plan.days.length : 0);
const aiMeals = (b) => (JSON.stringify((b && b.plan) || {}).match(/EQA (Banana rice porridge|Chickpea potato bowl|Lentil rice curry|Apple rice cakes)/g) || []).length;
async function waitDone(app, u, id, ms = 8000) {
  const t0 = Date.now(); let last = null;
  while (id && Date.now() - t0 < ms) { last = await job(app, u, id); if (last.body && last.body.status === 'done') return last; await sleep(100); }
  return last || { status: 0, body: {} };
}
/** Counter and notice agree with the ledger at this moment. */
function agree(body, u, label) {
  const d = delta(u);
  if (body.source === 'ai') expect([label, 'ai body needs delta 1', d]).toEqual([label, 'ai body needs delta 1', 1]);
  else expect([label, 'builder body needs delta 0', d]).toEqual([label, 'builder body needs delta 0', 0]);
  if (/(did not|didn't|didn.t) use an AI credit/i.test(String(body.notice || ''))) expect([label, 'notice says no credit used', d]).toEqual([label, 'notice says no credit used', 0]);
  if (typeof body.remaining === 'number') expect([label, 'remaining', body.remaining]).toEqual([label, 'remaining', LIMIT - used(u)]);
}
function expectInstant(res, u, label, strict = true) {
  expect(res.status).toBe(200);
  expect(res.body.source).toBe('builder');
  expect(planDays(res.body)).toBe(7);
  expect(/basic/i.test(String(res.body.notice || ''))).toBe(true);
  expect(typeof jobId(res)).toBe('string');
  if (strict) agree(res.body, u, label + ' instant');
}
async function withSkew(ms, fn) { const real = Date.now; Date.now = () => real() + ms; try { return await fn(); } finally { Date.now = real; } }

beforeEach(() => {
  for (const r of mockPending) r.destroy(); mockPending.clear();
  mockSent.length = 0; for (const k of Object.keys(mockDayHits)) delete mockDayHits[k];
  mockPlan = {}; mockMode = 'ok'; mockFastMs = 30; mockUsageShape = 'real';
  fake.clearFaults();
});
afterEach(async () => { await sleep(3200); fake.clearFaults(); for (const r of mockPending) r.destroy(); mockPending.clear(); }, 20000);

const T = 40000;
describe('EQA FM-01 r4 M1: the ledger moves only when an AI week is delivered', () => {
  for (const shape of ['real', 'standin']) {
    it(`${shape === 'real' ? 'M1-a' : 'G-M1-a'} [${shape}] AI hung: instant response net 0, notice and remaining agree, every pending read net 0, builder end net 0`, async () => {
      mockUsageShape = shape; mockMode = 'hang';
      const u = newUser(); const A = instance(); const B = instance();
      const t0 = Date.now(); const res = await gen(A, u);
      expect(Date.now() - t0 < 1000).toBe(true);
      expectInstant(res, u, 'M1-a');
      const id = jobId(res); let pendingReads = 0;
      for (let i = 0; i < 12; i++) {
        const r = await job(i % 2 ? A : B, u, id);
        expect(r.status).toBe(200);
        agree(r.body, u, 'M1-a read ' + i);
        if (r.body.status === 'pending') pendingReads += 1; else break;
        await sleep(150);
      }
      expect(pendingReads > 0).toBe(true);
      const done = await waitDone(B, u, id);
      expect(done.body.status).toBe('done'); expect(done.body.source).toBe('builder');
      await sleep(300); agree(done.body, u, 'M1-a end'); expect(delta(u)).toBe(0);
    }, T);
    it(`M1-b [${shape}] AI week delivered: +1 exactly, however often and wherever it is read`, async () => {
      mockUsageShape = shape; mockFastMs = 300;
      const u = newUser(); const A = instance(); const B = instance();
      const res = await gen(A, u); expectInstant(res, u, 'M1-b');
      const id = jobId(res);
      const done = await waitDone(B, u, id);
      expect(done.body.status).toBe('done'); expect(done.body.source).toBe('ai');
      expect(planDays(done.body)).toBe(7); expect(aiMeals(done.body) > 0).toBe(true);
      expect(/basic/i.test(String(done.body.notice || ''))).toBe(false);
      agree(done.body, u, 'M1-b delivered'); expect(delta(u)).toBe(1);
      for (const app of [A, B, A, B, B]) { const r = await job(app, u, id); expect(r.body.source).toBe('ai'); agree(r.body, u, 'M1-b re-read'); }
      await sleep(300); expect(delta(u)).toBe(1);
    }, T);
    it(`${shape === 'real' ? 'M1-c' : 'G-M1-c'} [${shape}] partial week (Sunday fails every attempt) and a 429 after the retry: builder, net 0 at every read`, async () => {
      mockUsageShape = shape; mockPlan = { Sunday: ['err', 'err', 'err'], Wednesday: ['429', '429', '429'] };
      const u = newUser(); const A = instance();
      const res = await gen(A, u); expectInstant(res, u, 'M1-c');
      const id = jobId(res);
      for (let i = 0; i < 8; i++) { const r = await job(A, u, id); agree(r.body, u, 'M1-c read ' + i); if (r.body.status === 'done') break; await sleep(300); }
      const done = await waitDone(A, u, id);
      expect(done.body.status).toBe('done'); expect(done.body.source).toBe('builder'); expect(aiMeals(done.body)).toBe(0);
      expect(mockDayHits.Wednesday).toBe(2);
      await sleep(300); agree(done.body, u, 'M1-c end'); expect(delta(u)).toBe(0);
    }, T);
  }
  it('M1-d shape parity: hung and delivered scenarios give identical ledger results with and without previewAiAllowance', async () => {
    const results = {};
    for (const shape of ['real', 'standin']) {
      mockUsageShape = shape; mockMode = 'hang';
      const u1 = newUser(); const A = instance();
      const r1 = await gen(A, u1); expectInstant(r1, u1, 'M1-d hang ' + shape);
      const instant = delta(u1); const instantRemaining = typeof r1.body.remaining === 'number' ? r1.body.remaining : 'absent';
      await waitDone(A, u1, jobId(r1)); await sleep(300);
      mockMode = 'ok'; mockFastMs = 100;
      const u2 = newUser(); const r2 = await gen(A, u2); const d2 = await waitDone(A, u2, jobId(r2));
      results[shape] = { instant, instantRemaining, hungEnd: delta(u1), delivered: d2.body.source, deliveredDelta: delta(u2) };
      await sleep(3200);
    }
    expect(results.real).toEqual(results.standin);
    expect([LIMIT - PRIOR, 'absent']).toContain(results.real.instantRemaining);
    expect({ ...results.real, instantRemaining: 'x' }).toEqual({ instant: 0, instantRemaining: 'x', hungEnd: 0, delivered: 'ai', deliveredDelta: 1 });
  }, 60000);
  it('G-1 control: at 10 of 10 the answer is 429 upgrade and no job; at 9 of 10 one delivered week takes the 10th', async () => {
    const full = newUser(10); const A = instance();
    const r = await gen(A, full); expect(r.status).toBe(429); expect(r.body.upgrade).toBe(true); expect(xai()).toBe(0); expect(delta(full)).toBe(0);
    const nine = newUser(9); const r2 = await gen(A, nine); expect(r2.status).toBe(200);
    const d = await waitDone(A, nine, jobId(r2)); expect(d.body.source).toBe('ai'); expect(used(nine)).toBe(10);
  }, T);
});

describe('EQA FM-01 r4 M2: a frozen pending job ends, without a charge or a second refund', () => {
  it('M2-a instance died: a pending row past deadline+margin is finished by the next GET on another instance as a 7-day basic week; ledger back to prior, once', async () => {
    mockMode = 'hang';
    const u = newUser(); const A = instance();
    const res = await gen(A, u); expectInstant(res, u, 'M2-a', false); const id = jobId(res);
    expect(fake.rowsWithId(id).length > 0).toBe(true);
    expect(fake.age(id, 3600e3) > 0).toBe(true);
    const C = instance(); const D = instance();
    const first = await withSkew(3600e3, () => job(C, u, id));
    expect(first.status).toBe(200); expect(first.body.status).toBe('done'); expect(first.body.source).toBe('builder');
    expect(planDays(first.body)).toBe(7); expect(aiMeals(first.body)).toBe(0); expect(/basic/i.test(String(first.body.notice || ''))).toBe(true);
    agree(first.body, u, 'M2-a first');
    for (const app of [C, D, C, D]) { const r = await withSkew(3600e3, () => job(app, u, id)); expect(r.body.status).toBe('done'); expect(r.body.source).toBe('builder'); agree(r.body, u, 'M2-a repeat'); }
    await sleep(3300); // the original instance reaches its own deadline and finishes: it must not refund again
    const last = await job(D, u, id); expect(last.body.status).toBe('done'); expect(last.body.source).toBe('builder');
    expect(used(u)).toBe(PRIOR);
  }, T);
  it('G-4 guard: the pending read before the deadline is still pending (the expiry does not fire early)', async () => {
    mockMode = 'hang';
    const u = newUser(); const A = instance(); const C = instance();
    const res = await gen(A, u); const id = jobId(res); expect(typeof id).toBe('string');
    const r = await job(C, u, id);
    expect(r.status).toBe(200); expect(r.body.status).toBe('pending'); expect(r.body.source).toBe('builder');
  }, T);
  it('G-2 guard: a delivered AI week read late (row an hour old) is still the AI week and is charged once', async () => {
    mockFastMs = 100;
    const u = newUser(); const A = instance();
    const res = await gen(A, u); const id = jobId(res); expect(typeof id).toBe('string');
    await sleep(1500); fake.age(id, 3600e3);
    const C = instance(); const r = await withSkew(3600e3, () => job(C, u, id));
    expect(r.body.status).toBe('done'); expect(r.body.source).toBe('ai'); expect(aiMeals(r.body) > 0).toBe(true);
    await job(C, u, id); await job(A, u, id); await sleep(200); expect(delta(u)).toBe(1);
  }, T);
  it('M2-c after an expired job the customer can generate again: new AI week delivered, one credit for it, none for the dead one', async () => {
    mockMode = 'hang';
    const u = newUser(); const A = instance();
    const r1 = await gen(A, u); const id1 = jobId(r1); expect(typeof id1).toBe('string');
    fake.age(id1, 3600e3); const C = instance();
    const e = await withSkew(3600e3, () => job(C, u, id1)); expect(e.body.status).toBe('done'); expect(e.body.source).toBe('builder');
    mockMode = 'ok'; mockFastMs = 100;
    const r2 = await withSkew(3600e3, () => gen(C, u)); expectInstant(r2, u, 'M2-c second', false);
    const d = await waitDone(C, u, jobId(r2)); expect(d.body.source).toBe('ai');
    await sleep(3300); expect(delta(u)).toBe(1);
  }, T);
});

describe('EQA FM-01 r4 M3: the job store survives a DB timeout and works across instances', () => {
  it('M3-a job store down at generate: still 200 and basic; no AI job runs without a written row (or no provider call at all); no charge; no dead job id', async () => {
    mockMode = 'ok';
    const u = newUser(); const A = instance(); const B = instance();
    fake.fault((s) => !/ai_usage_monthly/i.test(s), { error: 'timeout exceeded when trying to connect' });
    const res = await gen(A, u);
    expect(res.status).toBe(200); expect(res.body.source).toBe('builder'); expect(planDays(res.body)).toBe(7); expect(/basic/i.test(String(res.body.notice || ''))).toBe(true);
    const id = jobId(res);
    await sleep(1200);
    const wrote = id ? fake.rowsWithId(id).length > 0 : false;
    fake.clearFaults();
    if (!wrote) { expect(xai()).toBe(0); expect(delta(u)).toBe(0); }
    if (id && !wrote) { const r = await job(B, u, id); expect(r.status).toBe(200); expect(r.body.status).toBe('done'); expect(r.body.source).toBe('builder'); }
    expect(wrote || xai() === 0).toBe(true);
    await sleep(500); expect(delta(u) <= 1).toBe(true);
    if (!wrote) expect(delta(u)).toBe(0);
  }, T);
  it('M3-b one slow failed CREATE, then the DB recovers: the next customer on the same instance gets a written row, another instance finds it, the AI week is delivered once', async () => {
    const A = instance(); const B = instance();
    const u1 = newUser(); mockMode = 'hang';
    fake.fault((s) => /CREATE TABLE/i.test(s) && !/ai_usage_monthly/i.test(s), { times: 1, delayMs: 1100, error: 'timeout exceeded when trying to connect' });
    const r1 = await gen(A, u1); expect(r1.status).toBe(200); expect(r1.body.source).toBe('builder');
    await sleep(300);
    fake.clearFaults(); mockMode = 'ok'; mockFastMs = 150;
    const u2 = newUser(); const r2 = await gen(A, u2); expectInstant(r2, u2, 'M3-b second', false);
    const id2 = jobId(r2);
    expect(fake.rowsWithId(id2).length > 0).toBe(true);
    const early = await job(B, u2, id2); expect(early.status).toBe(200);
    const d = await waitDone(B, u2, id2); expect(d.status).toBe(200); expect(d.body.source).toBe('ai'); expect(delta(u2)).toBe(1);
    await sleep(3000); expect(delta(u1)).toBe(0);
  }, T);
  it('G-3 guard: a poll on another instance right after generate finds the job (pending), never 404', async () => {
    mockMode = 'hang';
    const u = newUser(); const A = instance(); const B = instance();
    const res = await gen(A, u); const id = jobId(res); expect(typeof id).toBe('string');
    const r = await job(B, u, id); expect(r.status).toBe(200); expect(['pending', 'done']).toContain(r.body.status);
    const other = newUser(); expect((await job(B, other, id)).status).toBe(404);
    expect((await job(B, null, id)).status).toBe(401);
  }, T);
});

describe('EQA FM-01 r4 M4: repeat taps and reloads never cost a second credit', () => {
  it('M4-a second tap on the same instance inside the window: one credit at most, the newest job ends AI, an older id is not an AI week', async () => {
    mockFastMs = 500;
    const u = newUser(); const A = instance();
    const r1 = await gen(A, u); const r2 = await gen(A, u);
    expect(r1.status).toBe(200); expect(r2.status).toBe(200);
    const id1 = jobId(r1); const id2 = jobId(r2); expect(typeof id1).toBe('string'); expect(typeof id2).toBe('string');
    const d2 = await waitDone(A, u, id2); expect(d2.body.status).toBe('done'); expect(d2.body.source).toBe('ai');
    if (id1 !== id2) { const d1 = await waitDone(A, u, id1); expect(d1.body.status).toBe('done'); expect(d1.body.source).toBe('builder'); }
    await sleep(3000); await job(A, u, id2); await job(A, u, id1);
    expect(delta(u)).toBe(1);
  }, T);
  it('M4-b at 9 of 10 a second tap inside the window is not refused: both 200, one job delivered, 10 of 10 afterwards', async () => {
    mockFastMs = 400;
    const u = newUser(9); const A = instance();
    const r1 = await gen(A, u); const r2 = await gen(A, u);
    expect(r1.status).toBe(200); expect(r2.status).toBe(200);
    const d = await waitDone(A, u, jobId(r2)); expect(d.body.source).toBe('ai');
    await sleep(2800); expect(used(u)).toBe(10);
  }, T);
  it('M4-c three taps at once: all 200, at most one credit, the newest id ends AI', async () => {
    mockFastMs = 400;
    const u = newUser(); const A = instance();
    const rs = await Promise.all([gen(A, u), gen(A, u), gen(A, u)]);
    for (const r of rs) { expect(r.status).toBe(200); expect(typeof jobId(r)).toBe('string'); }
    const ids = rs.map(jobId);
    const results = [];
    for (const id of new Set(ids)) results.push((await waitDone(A, u, id)).body);
    expect(results.filter((b) => b.source === 'ai').length).toBe(1);
    await sleep(3000); expect(delta(u)).toBe(1);
  }, T);
  it('M4-d reload mid-job: the page comes back on another instance and taps Generate again with the same settings: the same job (or a replacing one), at most one credit', async () => {
    mockFastMs = 500;
    const u = newUser(); const A = instance(); const B = instance();
    const r1 = await gen(A, u); const id1 = jobId(r1); expect(typeof id1).toBe('string');
    await sleep(150);
    const r2 = await gen(B, u); expect(r2.status).toBe(200); const id2 = jobId(r2); expect(typeof id2).toBe('string');
    const d2 = await waitDone(B, u, id2); expect(d2.body.source).toBe('ai');
    if (id1 !== id2) { const d1 = await waitDone(B, u, id1); expect(d1.body.status).toBe('done'); expect(d1.body.source).toBe('builder'); }
    await sleep(3000); await job(A, u, id1); await job(B, u, id2);
    expect(delta(u)).toBe(1);
  }, T);
});

describe('EQA FM-01 r4 S10: a job-store error at hand-over never charges', () => {
  for (const shape of ['real', 'standin']) {
    it(`S10-${shape === 'real' ? 'a' : 'b'} [${shape}] AI week finished, store errors on every read and write of the job: no response may charge; after recovery one read charges exactly once`, async () => {
      mockUsageShape = shape; mockFastMs = 100;
      const u = newUser(); const A = instance(); const B = instance();
      const res = await gen(A, u); const id = jobId(res); expect(typeof id).toBe('string');
      await sleep(1800); // the week is built
      fake.fault((s) => !/ai_usage_monthly/i.test(s), { error: 'connection terminated unexpectedly' });
      for (const app of [A, B, A]) { const r = await job(app, u, id); expect(r.status === 200 || r.status === 503).toBe(true); if (r.status === 200) agree(r.body, u, 'S10 during outage'); expect(delta(u)).toBe(0); }
      fake.clearFaults();
      const ok = await waitDone(A, u, id); expect(ok.body.source).toBe('ai');
      for (const app of [A, B, A]) await job(app, u, id);
      await sleep(300); expect(delta(u)).toBe(1);
    }, T);
  }
});

describe('EQA FM-01 r4 P: nothing else moved', () => {
  it('P-1 vercel.json is still byte-identical to 57e992d', () => {
    const sha = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(__dirname, 'vercel.json'))).digest('hex');
    expect(sha).toBe('4af5d34d3eddacda15b0a3bc13f2e1a08cafb51bbaf72bf63ed666f5735a378d');
  });
  it('P-2 the fake Postgres was never asked for SQL it cannot run (job SQL stays inside the supported forms)', () => {
    expect(fake.state().unparsed).toEqual([]);
  });
});
