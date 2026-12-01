/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA LOCKED (1 Dec 2026 ~2:58pm AEDT, Elite QA). FM-01 r3 FIRST SLICE: background AI week, instant labelled basic plan.
 * Commit UNCHANGED at repo root as the round's first commit (red on 57e992d). Brief: /workspace/desk/fitmunch/briefs/fm-01-redesign-brief-2026-12-01.md.
 * Contract this lock fixes (first slice):
 *   POST /api/meal-plan/generate (AI path) answers at once with a 7-day builder week: source 'builder', a notice that says it is a
 *   basic plan (matches /basic/i), and job: { id, status: 'pending' }. It never waits on the AI and is never labelled 'ai'.
 *   GET /api/meal-plan/jobs/:id (auth) returns { success: true, status: 'pending' | 'done' }. When done: source 'ai' with a 7-day AI plan,
 *   or source 'builder' (no AI plan). Another user's job, or an unknown id, is 404. No token is 401.
 *   No charge unless an AI week is delivered: net credits (consumed - refunded) are 0 at the instant response, 0 after a failed job
 *   (including 3 at once), and exactly 1 after an AI week is delivered.
 *   No prod change: vercel.json is byte-identical to 57e992d.
 * Timing scaled as r1/r2: MEAL_PLAN_ATTEMPT_MS 1500, MEAL_PLAN_BUDGET_MS 2500. "At once" means under 800ms with the AI hung.
 */

const mockSent = [];            // every xAI request body seen by the double
const mockPending = new Set();  // hung requests, cleaned up after each test
let mockFastMs = 30;
let mockValidWeek = null;
let mockPlan = {};
let mockMode = 'ok';        // every xAI call: 'ok' (answers after mockFastMs) | 'hang' (never answers) | 'err' (HTTP 500)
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
        let act = mockMode;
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

beforeEach(() => { mockSent.length = 0; mockUsage.consumed = 0; mockUsage.refunded = 0; mockMode = 'ok'; mockFastMs = 30; });
const net = () => mockUsage.consumed - mockUsage.refunded;
const other = `Bearer ${jwt.sign({ userId: '00000000-0000-4000-8000-0000000003f3' }, process.env.JWT_SECRET)}`;
const job = (id, who = auth) => request(app).get('/api/meal-plan/jobs/' + encodeURIComponent(id)).set('Authorization', who);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitDone(id, ms = 6000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < ms) {
    last = await job(id);
    if (last.body && last.body.status === 'done') return last;
    await sleep(100);
  }
  return last;
}
const jobId = (res) => (res.body && res.body.job && typeof res.body.job.id === 'string' ? res.body.job.id : null);

describe('EQA FM-01 r3 I: instant labelled basic plan', () => {
  for (const run of [1, 2]) {
    it(`I1 run ${run}: AI hung -> 200 in under 800ms, builder week of 7 days, basic-plan notice, never 'ai'`, async () => {
      mockMode = 'hang';
      const t0 = Date.now();
      const res = await gen();
      const ms = Date.now() - t0;
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.source).toBe('builder');
      expect(planDays(res).length).toBe(7);
      expect(aiDays(res)).toBe(0);
      expect(typeof res.body.notice).toBe('string');
      expect(/basic/i.test(res.body.notice)).toBe(true);
      expect(ms).toBeLessThan(800);
    });
  }
  it('I2 AI answers fast -> the request still returns the builder week at once with a pending job (AI week only via the job)', async () => {
    const res = await gen();
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('builder');
    expect(aiDays(res)).toBe(0);
    expect(jobId(res)).not.toBe(null);
  });
});

describe('EQA FM-01 r3 J: background job status', () => {
  it('J1 AI hung -> response carries job { id, status: pending }; GET jobs/:id says pending', async () => {
    mockMode = 'hang';
    const res = await gen();
    expect(jobId(res)).not.toBe(null);
    expect(res.body.job.status).toBe('pending');
    const s = await job(jobId(res));
    expect(s.status).toBe(200);
    expect(s.body.success).toBe(true);
    expect(s.body.status).toBe('pending');
  });
  for (const run of [1, 2]) {
    it(`J2 run ${run}: AI answers after 1200ms -> job done with source ai, 7 AI days, credit charged exactly once`, async () => {
      mockFastMs = 1200;
      const t0 = Date.now();
      const res = await gen();
      expect(Date.now() - t0).toBeLessThan(800);
      expect(net()).toBe(0);
      const s = await waitDone(jobId(res) || 'none');
      expect(s && s.body.status).toBe('done');
      expect(s.body.source).toBe('ai');
      const days = s.body.plan && Array.isArray(s.body.plan.days) ? s.body.plan.days : [];
      expect(days.length).toBe(7);
      expect(days.filter((d) => JSON.stringify(d).includes(AI_NAME)).length).toBe(7);
      expect(net()).toBe(1);
    });
  }
  it('J3 another user cannot read the job (404); unknown id is 404; no token is 401', async () => {
    mockMode = 'hang';
    const res = await gen();
    const id = jobId(res) || 'none';
    expect((await job(id, other)).status).toBe(404);
    expect((await job('eqa-no-such-job')).status).toBe(404);
    expect((await request(app).get('/api/meal-plan/jobs/' + encodeURIComponent(id))).status).toBe(401);
  });
});

describe('EQA FM-01 r3 C: no charge on fallback', () => {
  it('C1 AI hung -> net credits 0 at the instant response', async () => {
    mockMode = 'hang';
    const res = await gen();
    expect(res.status).toBe(200);
    expect(net()).toBe(0);
  });
  for (const run of [1, 2]) {
    it(`C2 run ${run}: provider 500 on every call -> job done as builder, no AI plan, net credits 0`, async () => {
      mockMode = 'err';
      const res = await gen();
      expect(res.body.source).toBe('builder');
      const s = await waitDone(jobId(res) || 'none');
      expect(s && s.body.status).toBe('done');
      expect(s.body.source).toBe('builder');
      expect(net()).toBe(0);
    });
  }
  it('C3 three generations at once with provider 500 -> all 200 builder at once, all jobs done builder, net credits 0', async () => {
    mockMode = 'err';
    const t0 = Date.now();
    const rs = await Promise.all([gen(), gen(), gen()]);
    expect(Date.now() - t0).toBeLessThan(1500);
    for (const r of rs) { expect(r.status).toBe(200); expect(r.body.source).toBe('builder'); }
    for (const r of rs) { const s = await waitDone(jobId(r) || 'none'); expect(s && s.body.status).toBe('done'); expect(s.body.source).toBe('builder'); }
    expect(net()).toBe(0);
  });
});

describe('EQA FM-01 r3 P: no prod change, existing paths kept', () => {
  it('P1 vercel.json is byte-identical to 57e992d', () => {
    const sha = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(__dirname, 'vercel.json'))).digest('hex');
    expect(sha).toBe('4af5d34d3eddacda15b0a3bc13f2e1a08cafb51bbaf72bf63ed666f5735a378d');
  });
  it('P2 control: builderOnly onboarding plan is still instant builder with no AI call and no charge', async () => {
    const res = await request(app).post('/api/meal-plan/generate').set('Authorization', auth).send({ goal: 'maintain', days: 7, calories: 2000, protein: 120, dietary: [], builderOnly: true });
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('builder');
    expect(xaiBodies().length).toBe(0);
    expect(mockUsage.consumed).toBe(0);
  });
  it('P3 control: a diet filter still gives the checked builder week, no AI call, no charge', async () => {
    const res = await request(app).post('/api/meal-plan/generate').set('Authorization', auth).send({ goal: 'maintain', days: 7, calories: 2000, protein: 120, dietary: ['vegetarian'] });
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('builder');
    expect(xaiBodies().length).toBe(0);
    expect(mockUsage.consumed).toBe(0);
  });
});
