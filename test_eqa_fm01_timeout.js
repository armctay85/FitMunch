'use strict';
/**
 * EQA LOCKED (1 Dec 2026, Elite QA). FM-01/76 AI meal plan timeout. Commit UNCHANGED as the round's first commit.
 * Class: a plan-route grokChat call for a big JSON week is mockSent with no reasoning_effort, misses the attempt cap,
 * and the customer gets the food-database builder instead of an AI plan.
 *   T1  plan-route grokChat sends reasoning_effort 'none' for grok-4.3 ids; other model ids omit it.
 *   T2  fake slow provider (real ai-client, real meal-planner route, https double): it answers in time ONLY when
 *       the request carries reasoning_effort 'none', otherwise it hangs past the attempt cap.
 *       With grok-4.3 the customer gets the AI week (source is not builder, no builder notice, credit kept spent once).
 *   T3  honest control: a model id that must not get 'none' still times out to the builder and the credit is refunded.
 * Factory-captured variables are mock-prefixed so babel-jest hoisting accepts them.
 * The only test hooks are env vars the code already reads (MEAL_PLAN_ATTEMPT_MS, MEAL_PLAN_BUDGET_MS, GROK_CHAT_MODEL).
 */

const mockSent = [];            // every xAI request body seen by the double
const mockPending = new Set();  // hung requests, cleaned up after each test
let mockFastMs = 30;
let mockValidWeek = null;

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
        const fast = parsed.reasoning_effort === 'none';
        if (!fast) { mockPending.add(req); return; } // slow provider: never answers inside the cap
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
const aiClient = require('./lib/ai-client');

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const meal = (name, ingredients, kcal) => ({ name, ingredients, calories: kcal, protein: Math.round(kcal * 0.25 / 4), carbs: Math.round(kcal * 0.45 / 4), fat: Math.round(kcal * 0.3 / 9) });
mockValidWeek = () => ({
  planName: 'EQA AI week', summary: 'EQA fake provider week',
  days: DAYS.map((day) => ({ day, meals: {
    breakfast: meal('Banana rice porridge', [{ item: 'White rice', qty: '150g' }, { item: 'Banana', qty: '1' }], 500),
    lunch: meal('Chickpea and potato bowl', [{ item: 'Chickpeas', qty: '150g' }, { item: 'Potato', qty: '200g' }, { item: 'Spinach', qty: '50g' }], 600),
    dinner: meal('Lentil and rice curry', [{ item: 'Lentils', qty: '200g' }, { item: 'Brown rice', qty: '150g' }, { item: 'Tomato', qty: '100g' }], 700),
    snack: meal('Apple and rice cakes', [{ item: 'Apple', qty: '1' }, { item: 'Rice cakes', qty: '20g' }], 200),
  } })),
});

const auth = `Bearer ${jwt.sign({ userId: '00000000-0000-4000-8000-0000000001f1' }, process.env.JWT_SECRET)}`;
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use('/api/meal-plan', require('./meal-planner'));
const gen = () => request(app).post('/api/meal-plan/generate').set('Authorization', auth).send({ goal: 'maintain', days: 7, calories: 2000, protein: 120, dietary: [] });
const xaiBodies = () => mockSent.filter((s) => s.host === 'api.x.ai').map((s) => s.body);

beforeEach(() => { mockSent.length = 0; mockUsage.consumed = 0; mockUsage.refunded = 0; });

describe('EQA FM-01/76 T1: plan-route grokChat reasoning_effort', () => {
  for (const model of [undefined, 'grok-4.3', 'grok-4.3-latest']) {
    it(`T1a ${model || 'default model'}: /meal-plan/generate request carries reasoning_effort 'none'`, async () => {
      if (model) process.env.GROK_CHAT_MODEL = model;
      const ctrl = new AbortController();
      const stop = setTimeout(() => ctrl.abort(), 1000); // a hung (no 'none') request fails fast instead of waiting 20s
      await aiClient.chatJson({ messages: [{ role: 'user', content: 'week' }], maxTokens: 8192, temperature: 0.6, route: '/meal-plan/generate', signal: ctrl.signal }).catch(() => {});
      clearTimeout(stop);
      const b = xaiBodies();
      expect(b.length).toBeGreaterThan(0);
      expect(b[0].reasoning_effort).toBe('none');
      expect(b[0].max_tokens).toBe(8192);
    });
  }
  for (const model of ['grok-3', 'grok-4-fast', 'grok-4.30']) {
    it(`T1b ${model}: no reasoning_effort is mockSent (a 400 would stop the chain)`, async () => {
      process.env.GROK_CHAT_MODEL = model;
      const ctrl = new AbortController();
      const stop = setTimeout(() => ctrl.abort(), 1000);
      await aiClient.chatJson({ messages: [{ role: 'user', content: 'week' }], maxTokens: 8192, route: '/meal-plan/generate', signal: ctrl.signal }).catch(() => {});
      clearTimeout(stop);
      const b = xaiBodies();
      expect(b.length).toBeGreaterThan(0);
      expect(Object.prototype.hasOwnProperty.call(b[0], 'reasoning_effort')).toBe(false);
    });
  }
});

describe('EQA FM-01/76 T2: fake slow provider, real route', () => {
  for (const run of [1, 2]) {
    it(`T2 run ${run}: grok-4.3 week arrives as an AI plan, not the food-database builder`, async () => {
      const t0 = Date.now();
      const res = await gen();
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.source).not.toBe('builder');
      expect(res.body.notice).toBe(undefined);
      expect(JSON.stringify(res.body)).not.toMatch(/didn't answer|food database/i);
      expect(Array.isArray(res.body.plan && res.body.plan.days) ? res.body.plan.days.length : 0).toBe(7);
      expect(xaiBodies()[0].reasoning_effort).toBe('none');
      expect(mockUsage.consumed).toBe(1);
      expect(mockUsage.refunded).toBe(0);   // an AI week is a used credit, charged once
      expect(Date.now() - t0).toBeLessThan(1500);            // inside the attempt cap, not saved by a retry
    });
  }
});

describe('EQA FM-01/76 T3: honest control (stays green before and after the fix)', () => {
  it('T3 a model id that must not get none still hits the cap: builder week, notice, credit refunded once', async () => {
    process.env.GROK_CHAT_MODEL = 'grok-3';
    const res = await gen();
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('builder');
    expect(typeof res.body.notice).toBe('string');
    expect(mockUsage.refunded).toBe(1);
  });
});
