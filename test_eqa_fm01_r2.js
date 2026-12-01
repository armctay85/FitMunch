'use strict';
/**
 * EQA LOCKED (1 Dec 2026, Elite QA). FM-01/76 r2, from the PR 250 @0c46046 FAIL (M1, M2, M3). Commit UNCHANGED as the round's first commit.
 *   M1  No mixed week. When some days miss, retry them once. If they still miss, the whole week falls back to the builder:
 *       source 'builder', builder notice, credit refunded once, no AI meals in it. A recovered retry gives 7 AI days and keeps the credit spent.
 *   M2  No test detection in product code (no chatJsonIsMocked, no .mock or jest checks). A mock-flagged chatJson still gets the per-day path.
 *   M3  reasoning_effort 'none' goes on /meal-plan/generate only. /ai/insight, /ai/chat, /ai/workout-plan, /ai/weekly-review and no-route bodies omit it.
 * Timing is scaled from prod (attempt 20000 / budget 25000 becomes 1500 / 2500), the same ratio as the r1 locked test.
 * Factory-captured variables are mock-prefixed so babel-jest hoisting accepts them.
 */

const mockSent = [];            // every xAI request body seen by the double
const mockPending = new Set();  // hung requests, cleaned up after each test
let mockFastMs = 30;
let mockValidWeek = null;
let mockPlan = {};          // dayName -> array of per-attempt behaviours: 'ok' | 'hang' | 'err'
const mockDayHits = {};

jest.mock('https', () => {
  const actual = jest.requireActual('https');
  return {
    ...actual,
    request: (opts, onRes) => {
      const { EventEmitter } = require('events');
      const req = new EventEmitter();
      let body = '';
      let timer = null;
      req.write = (c) => { body += c; };
      req.setTimeout = () => req;
      req.destroy = () => { if (timer) clearTimeout(timer); mockPending.delete(req); };
      req.end = () => {
        let parsed = {};
        try { parsed = JSON.parse(body); } catch (_) {}
        mockSent.push({ host: opts.hostname, path: opts.path, body: parsed });
        const txt = JSON.stringify(parsed.messages || '');
        const m = txt.match(/for (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) only/);
        let act = 'ok';
        if (m) {
          const n = (mockDayHits[m[1]] = (mockDayHits[m[1]] || 0) + 1);
          const seq = mockPlan[m[1]];
          if (seq) act = seq[Math.min(n, seq.length) - 1];
        }
        if (act === 'hang') { mockPending.add(req); return; }
        if (act === 'err') {
          timer = setTimeout(() => { const res = new EventEmitter(); res.statusCode = 500; onRes(res); res.emit('data', JSON.stringify({ error: { message: 'eqa 500' } })); res.emit('end'); }, 20);
          return;
        }
        timer = setTimeout(() => {
          const res = new EventEmitter();
          res.statusCode = 200;
          onRes(res);
          const payload = { choices: [{ message: { content: JSON.stringify(mockValidWeek()) } }], usage: { prompt_tokens: 900, completion_tokens: 3000 } };
          res.emit('data', JSON.stringify(payload));
          res.emit('end');
        }, mockFastMs);
      };
      return req;
    },
  };
});
jest.mock('pg', () => ({
  Pool: class {
    query(sql, params) {
      if (/^\s*(INSERT INTO|UPDATE) meal_plans/i.test(sql)) return Promise.resolve({ rows: [{ id: 1 }] });
      return Promise.resolve({ rows: [] });
    }
    connect() { return Promise.resolve({ query: this.query.bind(this), release() {} }); }
    end() { return Promise.resolve(); }
    on() {}
  },
}));
const mockUsage = { consumed: 0, refunded: 0 }; // plain counters (no jest.fn helpers needed)
jest.mock('./lib/ai-usage', () => ({
  checkAndConsume: async () => { mockUsage.consumed += 1; return { allowed: true, remaining: 5 }; },
  refundAiCall: async () => { mockUsage.refunded += 1; return true; },
  isSmokeAccount: () => false,
  refundSmokeOnFailure: () => {},
}));
jest.mock('./server/storage.js', () => {
  const actual = jest.requireActual('./server/storage.js');
  return {
    ...actual,
    getUserById: jest.fn(async () => ({ id: 'u1', email: 'eqa@example.com', subscriptionTier: 'premium', settings: { aiDataConsent: true } })),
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
for (const k of ['XAI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GROK_CHAT_MODEL', 'MEAL_PLAN_ATTEMPT_MS', 'MEAL_PLAN_BUDGET_MS', 'DATABASE_URL', 'JWT_SECRET']) SAVED[k] = process.env[k];
process.env.XAI_API_KEY = 'eqa-fake-key-not-real';
delete process.env.OPENAI_API_KEY;      // xAI only: the 26/28 Nov fallbacks were out of credit
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GROK_CHAT_MODEL;     // production default (grok-4.3)
process.env.MEAL_PLAN_ATTEMPT_MS = '1500'; // same shape as prod (attempt < budget, no time for a retry), scaled down
process.env.MEAL_PLAN_BUDGET_MS = '2500';
process.env.DATABASE_URL = SAVED.DATABASE_URL || 'postgres://mocked/never-used';
process.env.JWT_SECRET = SAVED.JWT_SECRET || 'fitmunch-dev-secret';
afterAll(() => { for (const [k, v] of Object.entries(SAVED)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
afterEach(() => { for (const r of mockPending) r.destroy(); mockPending.clear(); delete process.env.GROK_CHAT_MODEL; });

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const aiClient = require('./lib/ai-client');

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const AI_NAME = 'Banana rice porridge';
const meal = (name, ingredients, kcal) => ({ name, ingredients, calories: kcal, protein: Math.round(kcal * 0.25 / 4), carbs: Math.round(kcal * 0.45 / 4), fat: Math.round(kcal * 0.3 / 9) });
mockValidWeek = () => ({
  planName: 'EQA AI week', summary: 'EQA fake provider week',
  days: DAYS.map((day) => ({ day, meals: {
    breakfast: meal(AI_NAME, [{ item: 'White rice', qty: '150g' }, { item: 'Banana', qty: '1' }], 500),
    lunch: meal('Chickpea and potato bowl', [{ item: 'Chickpeas', qty: '150g' }, { item: 'Potato', qty: '200g' }, { item: 'Spinach', qty: '50g' }], 600),
    dinner: meal('Lentil and rice curry', [{ item: 'Lentils', qty: '200g' }, { item: 'Brown rice', qty: '150g' }, { item: 'Tomato', qty: '100g' }], 700),
    snack: meal('Apple and rice cakes', [{ item: 'Apple', qty: '1' }, { item: 'Rice cakes', qty: '20g' }], 200),
  } })),
});

const auth = `Bearer ${jwt.sign({ userId: '00000000-0000-4000-8000-0000000002f2' }, process.env.JWT_SECRET)}`;
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use('/api/meal-plan', require('./meal-planner'));
const gen = () => request(app).post('/api/meal-plan/generate').set('Authorization', auth).send({ goal: 'maintain', days: 7, calories: 2000, protein: 120, dietary: [] });
const xaiBodies = () => mockSent.filter((s) => s.host === 'api.x.ai').map((s) => s.body);
const planDays = (res) => (res.body.plan && Array.isArray(res.body.plan.days) ? res.body.plan.days : []);
const aiDays = (res) => planDays(res).filter((d) => JSON.stringify(d).includes(AI_NAME)).length;

beforeEach(() => { mockSent.length = 0; mockUsage.consumed = 0; mockUsage.refunded = 0; mockPlan = {}; for (const k of Object.keys(mockDayHits)) delete mockDayHits[k]; });

describe('EQA FM-01/76 r2 M1: no mixed week', () => {
  for (let k = 1; k <= 6; k++) {
    it(`M1a ${k} day(s) never answer: whole week is the builder, notice, refunded once, no AI meals`, async () => {
      for (const d of DAYS.slice(7 - k)) mockPlan[d] = ['hang'];
      const t0 = Date.now();
      const res = await gen();
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.source).toBe('builder');
      expect(typeof res.body.notice).toBe('string');
      expect(res.body.notice.length).toBeGreaterThan(10);
      expect(planDays(res).length).toBe(7);
      expect(aiDays(res)).toBe(0);
      expect(mockUsage.consumed).toBe(1);
      expect(mockUsage.refunded).toBe(1);
      for (const d of DAYS.slice(7 - k)) expect(mockDayHits[d] <= 2).toBe(true); // retried at most once
      expect(Date.now() - t0).toBeLessThan(2900);
    });
  }
  for (const run of [1, 2]) {
    it(`M1b run ${run}: 3 days hang first, answer on the retry -> 7 AI days, credit spent once, no notice`, async () => {
      for (const d of ['Friday', 'Saturday', 'Sunday']) mockPlan[d] = ['hang', 'ok'];
      const res = await gen();
      expect(res.status).toBe(200);
      expect(res.body.source).not.toBe('builder');
      expect(res.body.notice).toBe(undefined);
      expect(planDays(res).length).toBe(7);
      expect(aiDays(res)).toBe(7);
      expect(mockUsage.consumed).toBe(1);
      expect(mockUsage.refunded).toBe(0);
      for (const d of ['Friday', 'Saturday', 'Sunday']) expect(mockDayHits[d]).toBe(2);
    });
  }
  it('M1c one day errors (500) first, answers on the retry -> 7 AI days', async () => {
    mockPlan.Sunday = ['err', 'ok'];
    const res = await gen();
    expect(res.body.source).not.toBe('builder');
    expect(aiDays(res)).toBe(7);
    expect(mockUsage.refunded).toBe(0);
  });
  it('M1d one day errors twice -> builder week, refunded once, no AI meals', async () => {
    mockPlan.Wednesday = ['err', 'err'];
    const res = await gen();
    expect(res.body.source).toBe('builder');
    expect(typeof res.body.notice).toBe('string');
    expect(aiDays(res)).toBe(0);
    expect(mockUsage.refunded).toBe(1);
  });
  it('M1 control: all 7 days answer -> AI week, one request per day, credit spent once', async () => {
    const res = await gen();
    expect(res.body.source).not.toBe('builder');
    expect(aiDays(res)).toBe(7);
    expect(mockUsage.refunded).toBe(0);
    expect(xaiBodies().length).toBe(7);
  });
});

describe('EQA FM-01/76 r2 M2: no test detection in product code', () => {
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  for (const f of ['meal-planner.js', 'lib/ai-client.js', 'lib/meal-plan-engine.js']) {
    it(`M2a ${f} has no chatJsonIsMocked, .mock or jest checks`, () => {
      const code = strip(fs.readFileSync(path.join(__dirname, f), 'utf8'));
      expect(/chatJsonIsMocked/.test(code)).toBe(false);
      expect(/\.mock\b|_isMockFunction|\bjest\b|JEST_WORKER_ID/.test(code)).toBe(false);
    });
  }
  it('M2b a mock-flagged chatJson still gets the per-day path (7 calls, none at 8192)', async () => {
    const real = aiClient.chatJson;
    const calls = [];
    const flagged = (opts) => { calls.push(opts); return real(opts); };
    flagged.mock = { calls: [] }; flagged._isMockFunction = true;
    aiClient.chatJson = flagged;
    try {
      const res = await gen();
      expect(res.body.source).not.toBe('builder');
      expect(calls.length).toBe(7);
      expect(calls.every((c) => c.maxTokens < 8192)).toBe(true);
    } finally { aiClient.chatJson = real; }
  });
});

describe('EQA FM-01/76 r2 M3: none on the plan route only', () => {
  const body = async (route) => {
    const ctrl = new AbortController();
    const stop = setTimeout(() => ctrl.abort(), 300);
    const opts = { messages: [{ role: 'user', content: 'x' }], maxTokens: 100, signal: ctrl.signal };
    if (route) opts.route = route;
    await aiClient.chatJson(opts).catch(() => {});
    clearTimeout(stop);
    return xaiBodies()[0];
  };
  for (const route of ['/ai/insight', '/ai/chat', '/ai/workout-plan', '/ai/weekly-review', undefined]) {
    it(`M3a ${route || 'no route'}: grok-4.3 body has no reasoning_effort`, async () => {
      const b = await body(route);
      expect(!!b).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(b, 'reasoning_effort')).toBe(false);
    });
  }
  it('M3 control: /meal-plan/generate still sends none', async () => {
    const b = await body('/meal-plan/generate');
    expect(b.reasoning_effort).toBe('none');
  });
});
