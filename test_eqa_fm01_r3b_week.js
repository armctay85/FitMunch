/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA LOCKED (2 Dec 2026, Elite QA). FM-01 r3b SECOND LOCK: the week the customer ends up with, and what it costs them.
 * Commit UNCHANGED at repo root together with eqa_fm01_r3b_client.js (also unchanged), and add both to jest testMatch
 * ('**' + '/test_eqa_fm01_r3b_week.js'). Red-first: the lock-only commit must run CI red before the fix commits.
 * Contract (adds to r3, does not replace it):
 *   Server (POST /api/meal-plan/generate then GET /api/meal-plan/jobs/:id), with a production-shaped usage ledger
 *   (previewAiAllowance present, free tier 10 a month):
 *   W1 A partial week (one day fails on every attempt) ends as source 'builder' with no AI meals, a basic notice, net credits 0.
 *   W2 A day that gets HTTP 429 on the attempt and on the one retry: the week stays builder, that day was tried exactly twice, net 0.
 *   W3 Control: a day that gets 429 once and answers on the retry still gives a 7-day AI week, net credits exactly 1.
 *   W4 The r3 C1 contract on the real ledger: at the instant response net credits are 0 and the response's remaining is unchanged
 *      (the notice says the basic plan did not use an AI credit, so the counter must agree).
 *   W5 Two generates in flight whose AI weeks both land: the customer is charged for at most one week.
 *   Client (real app.html functions, eqa_fm01_r3b_client.js):
 *   K1 Basic week shows at once with the basic notice; the AI week swaps in on Meal Planner and Home, and on My Plan, with no reload.
 *   K2 A job that ends builder (e.g. 429 after the retry) never shows an AI label anywhere.
 *   K3 A job that is lost (404) or pending forever: the poll stops, the basic week stays, no AI label.
 *   K4 Two generates: the older job's AI week never paints over the newer week.
 *   K5 Home and My Plan tapped while the job is pending show the new basic week (not an older saved week first, no AI label);
 *      the AI week then lands on My Plan while it is open.
 * Timing scaled: day attempt 1500ms, job deadline 4000ms (both env names set). Not timing-precise; no real provider.
 */
const mockSent = [];
const mockPending = new Set();
let mockFastMs = 30;
let mockPlan = {};
let mockMode = 'ok';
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
jest.mock('pg', () => ({
  Pool: class {
    query(sql) { if (/^\s*(INSERT INTO|UPDATE) meal_plans/i.test(sql)) return Promise.resolve({ rows: [{ id: 1 }] }); return Promise.resolve({ rows: [] }); }
    connect() { return Promise.resolve({ query: this.query.bind(this), release() {} }); }
    end() { return Promise.resolve(); }
    on() {}
  },
}));
// Production-shaped ledger: the real module exports previewAiAllowance, checkAndConsume and refundAiCall. Free tier, 10 a month.
const mockLedger = { used: 0, limit: 10, consumed: 0, refunded: 0 };
jest.mock('./lib/ai-usage', () => ({
  isSmokeAccount: () => false,
  refundSmokeOnFailure: () => {},
  recordTokens: async () => 1,
  previewAiAllowance: async () => (mockLedger.used >= mockLedger.limit
    ? { allowed: false, limit: mockLedger.limit, used: mockLedger.used, upgrade: true }
    : { allowed: true, remaining: mockLedger.limit - mockLedger.used }),
  checkAndConsume: async () => {
    if (mockLedger.used >= mockLedger.limit) return { allowed: false, limit: mockLedger.limit, used: mockLedger.used, upgrade: true };
    mockLedger.used += 1; mockLedger.consumed += 1;
    return { allowed: true, remaining: mockLedger.limit - mockLedger.used };
  },
  refundAiCall: async () => { mockLedger.used -= 1; mockLedger.refunded += 1; return true; },
}));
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
for (const k of ['XAI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GROK_CHAT_MODEL', 'MEAL_PLAN_ATTEMPT_MS', 'MEAL_PLAN_BUDGET_MS', 'MEAL_PLAN_DAY_ATTEMPT_MS', 'MEAL_PLAN_JOB_DEADLINE_MS', 'DATABASE_URL', 'JWT_SECRET']) SAVED[k] = process.env[k];
process.env.XAI_API_KEY = 'eqa-fake-key-not-real';
delete process.env.OPENAI_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GROK_CHAT_MODEL;
process.env.MEAL_PLAN_ATTEMPT_MS = '1500';
process.env.MEAL_PLAN_DAY_ATTEMPT_MS = '1500';
process.env.MEAL_PLAN_BUDGET_MS = '4000';
process.env.MEAL_PLAN_JOB_DEADLINE_MS = '4000';
process.env.DATABASE_URL = SAVED.DATABASE_URL || 'postgres://mocked/never-used';
process.env.JWT_SECRET = SAVED.JWT_SECRET || 'fitmunch-dev-secret';
afterAll(() => { for (const [k, v] of Object.entries(SAVED)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const auth = `Bearer ${jwt.sign({ userId: '00000000-0000-4000-8000-0000000003b1' }, process.env.JWT_SECRET)}`;
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use('/api/meal-plan', require('./meal-planner'));
const gen = () => request(app).post('/api/meal-plan/generate').set('Authorization', auth).send({ goal: 'maintain', days: 7, calories: 2000, protein: 120, dietary: [] });
const job = (id) => request(app).get('/api/meal-plan/jobs/' + encodeURIComponent(id)).set('Authorization', auth);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jobId = (res) => (res.body && res.body.job && typeof res.body.job.id === 'string' ? res.body.job.id : null);
async function waitDone(id, ms = 9000) {
  const t0 = Date.now(); let last = null;
  while (id && Date.now() - t0 < ms) { last = await job(id); if (last.body && last.body.status === 'done') return last; await sleep(100); }
  return last || { body: {} };
}
const planText = (res) => JSON.stringify((res && res.body && res.body.plan) || {});
const aiMeals = (res) => (planText(res).match(/EQA (Banana rice porridge|Chickpea potato bowl|Lentil rice curry|Apple rice cakes)/g) || []).length;
const net = () => mockLedger.consumed - mockLedger.refunded;
function reset() {
  for (const r of mockPending) r.destroy(); mockPending.clear();
  mockSent.length = 0; for (const k of Object.keys(mockDayHits)) delete mockDayHits[k];
  mockPlan = {}; mockMode = 'ok'; mockFastMs = 30;
  mockLedger.used = 0; mockLedger.consumed = 0; mockLedger.refunded = 0;
}
beforeEach(reset);
afterEach(async () => { await sleep(4500); for (const r of mockPending) r.destroy(); mockPending.clear(); }, 15000);

describe('EQA FM-01 r3b W: the week the customer ends up with (server)', () => {
  for (const run of [1, 2]) {
    it(`W1 run ${run}: Sunday fails on every attempt -> job done builder, no AI meals, basic notice, net credits 0`, async () => {
      mockPlan = { Sunday: ['err', 'err', 'err'] };
      const res = await gen();
      expect(res.status).toBe(200);
      expect(res.body.source).toBe('builder');
      const done = await waitDone(jobId(res));
      expect(done.body.status).toBe('done');
      expect(done.body.source).toBe('builder');
      expect(aiMeals(done)).toBe(0);
      expect(/basic/i.test(String(done.body.notice || res.body.notice || ''))).toBe(true);
      await sleep(200);
      expect(net()).toBe(0);
    }, 30000);
  }
  for (const run of [1, 2]) {
    it(`W2 run ${run}: Wednesday gets 429 on the attempt and the retry -> week stays builder, Wednesday tried exactly twice, net 0`, async () => {
      mockPlan = { Wednesday: ['429', '429', '429'] };
      const res = await gen();
      const done = await waitDone(jobId(res));
      expect(done.body.status).toBe('done');
      expect(done.body.source).toBe('builder');
      expect(aiMeals(done)).toBe(0);
      expect(mockDayHits.Wednesday).toBe(2);
      await sleep(200);
      expect(net()).toBe(0);
    }, 30000);
  }
  it('W3 control: Friday gets 429 once then answers on the retry -> 7-day AI week, net credits exactly 1', async () => {
    mockPlan = { Friday: ['429', 'ok'] };
    const res = await gen();
    const done = await waitDone(jobId(res));
    expect(done.body.source).toBe('ai');
    expect(Array.isArray(done.body.plan && done.body.plan.days) ? done.body.plan.days.length : 0).toBe(7);
    await job(jobId(res)); await job(jobId(res));
    await sleep(200);
    expect(net()).toBe(1);
  }, 30000);
  it('W4 real ledger shape, AI hung: net credits 0 at the instant response and remaining unchanged (10)', async () => {
    mockMode = 'hang';
    const res = await gen();
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('builder');
    expect(net()).toBe(0);
    if (res.body.remaining !== undefined) expect(res.body.remaining).toBe(10);
    await waitDone(jobId(res));
  }, 30000);
  it('W5 two generates in flight, both AI weeks land -> charged for at most one week', async () => {
    mockFastMs = 300;
    const r1 = await gen();
    const r2 = await gen();
    const d2 = await waitDone(jobId(r2));
    await waitDone(jobId(r1));
    await job(jobId(r2));
    await sleep(500);
    expect(d2.body.status).toBe('done');
    expect(net() <= 1).toBe(true);
  }, 30000);
  it('P1 vercel.json is still byte-identical to 57e992d', () => {
    const sha = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(__dirname, 'vercel.json'))).digest('hex');
    expect(sha).toBe('4af5d34d3eddacda15b0a3bc13f2e1a08cafb51bbaf72bf63ed666f5735a378d');
  });
});

function client(scenario) {
  const out = execFileSync(process.execPath, [path.join(__dirname, 'eqa_fm01_r3b_client.js')], { env: { ...process.env, EQA_REPO: __dirname, EQA_SCENARIO: scenario }, encoding: 'utf8', timeout: 60000 });
  return JSON.parse(out);
}
const all = (o) => JSON.stringify(o.frames || {});
describe('EQA FM-01 r3b K: what the customer sees (real app.html functions)', () => {
  it('K1 basic week at once with the basic notice, then the AI week on Meal Planner, Home and My Plan with no reload', () => {
    const o = client('ai');
    expect(o.fatal).toBe(undefined);
    const f = o.frames;
    expect(f.afterGenerate.planner.name).toBe('EQA BASIC WEEK 1');
    expect(/basic/i.test(f.afterGenerate.planner.notice)).toBe(true);
    expect(/AI week/i.test(f.afterGenerate.home + ' ' + f.afterGenerate.planner.name)).toBe(false);
    expect(f.final.planner.name).toBe('EQA AI WEEK 1');
    expect(/basic/i.test(f.final.planner.notice)).toBe(false);
    expect(f.final.home).toContain('EQA AI WEEK 1');
    expect(f.myPlanAfterNav.myPlan).toContain('EQA AI WEEK 1');
    expect(f.myPlanAfterNav.myPlan.includes('EQA BASIC WEEK 1')).toBe(false);
    expect(o.reloads).toBe(0);
    expect(o.generatePosts).toBe(1);
    expect(o.errors).toEqual([]);
  }, 30000);
  it('K2 a job that ends builder (429 after the retry) never shows an AI label; the basic notice stays', () => {
    const o = client('builder');
    expect(o.fatal).toBe(undefined);
    expect(/AI week/i.test(all(o))).toBe(false);
    expect(o.frames.final.planner.name).toBe('EQA BASIC WEEK 1');
    expect(/basic/i.test(o.frames.final.planner.notice)).toBe(true);
    expect(o.frames.myPlanAfterNav.myPlan).toContain('EQA BASIC WEEK 1');
    expect(o.toasts.some((t) => /AI week/i.test(t))).toBe(false);
  }, 30000);
  for (const sc of ['lost', 'pending']) {
    it(`K3 ${sc}: the poll stops (finite reads), the basic week stays, no AI label, no reload`, () => {
      const o = client(sc);
      expect(o.fatal).toBe(undefined);
      expect(o.jobPolls > 0).toBe(true);
      expect(o.jobPolls <= 60).toBe(true);
      expect(o.frames.final.planner.name).toBe('EQA BASIC WEEK 1');
      expect(/AI week/i.test(all(o))).toBe(false);
      expect(o.reloads).toBe(0);
    }, 30000);
  }
  it('K4 two generates: the older job\'s AI week never paints over the newer week', () => {
    const o = client('twice');
    expect(o.fatal).toBe(undefined);
    expect(o.frames.afterSecondGenerate.planner.name).toBe('EQA BASIC WEEK 2');
    expect(o.frames.final.planner.name).toBe('EQA BASIC WEEK 2');
    expect(JSON.stringify({ a: o.frames.final, b: o.frames.homeAfterNav, c: o.frames.myPlanAfterNav }).includes('EQA AI WEEK 1')).toBe(false);
  }, 30000);
  it('K5 Home and My Plan tapped mid-job show the new basic week first, then the AI week lands on the open My Plan', () => {
    const o = client('inflight');
    expect(o.fatal).toBe(undefined);
    const f = o.frames;
    expect(f.inflightHome.home).toContain('EQA BASIC WEEK 1');
    expect(f.inflightHome.home.includes('EQA OLD SAVED WEEK')).toBe(false);
    const p = f.inflightPlan.myPlan;
    expect(p).toContain('EQA BASIC WEEK 1');
    expect(p.indexOf('EQA BASIC WEEK 1') < (p.indexOf('EQA OLD SAVED WEEK') < 0 ? Infinity : p.indexOf('EQA OLD SAVED WEEK'))).toBe(true);
    expect(/AI week/i.test(f.inflightHome.home + p)).toBe(false);
    expect(o.viewAtEnd).toBe('portal-plan');
    expect(f.final.myPlan).toContain('EQA AI WEEK 1');
    expect(o.reloads).toBe(0);
  });
});
