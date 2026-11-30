'use strict';
/**
 * EQA LOCKED (1 Dec 2026, Elite QA). FM-12/71 W3 widened to the dietGuard path. Commit UNCHANGED at r2 step 0.
 *   W3e  a user with saved diet or allergy filters (and a user whose profile can't be read) calling
 *        POST /api/ai/workout-plan gets a goal-shaped program: every pair of planner goals gives a different
 *        exercise list, and muscle gain vs fat loss differ in exercise NAMES (same normalising as W3c).
 *   W3f  that path stays food-free, makes no AI call and spends no AI credit (EQA #135 r4 S2 kept).
 * Today (d00e2c2) the filtered branch returns dietGuard.safeWorkoutPlan({ daysPerWeek, level }), which ignores goal.
 */
const fs = require('fs');
const path = require('path');

const mockAi = { calls: 0 };
const mockUsage = { consumed: 0 };
let mockProfile = {};
let mockProfileThrows = false;
jest.mock('pg', () => ({
  Pool: class {
    query() { return Promise.resolve({ rows: [] }); }
    connect() { return Promise.resolve({ query: () => Promise.resolve({ rows: [] }), release() {} }); }
    end() { return Promise.resolve(); }
    on() {}
  },
}));
jest.mock('./lib/ai-client', () => ({
  hasProvider: () => true,
  providerName: () => 'xai',
  chat: async () => { mockAi.calls += 1; return { ok: false, error: 'eqa_should_not_call' }; },
  chatJson: async () => { mockAi.calls += 1; return { ok: false, error: 'eqa_should_not_call' }; },
}));
jest.mock('./lib/ai-usage', () => ({
  checkAndConsume: async () => { mockUsage.consumed += 1; return { allowed: true, remaining: 5 }; },
  refundAiCall: async () => true,
  isSmokeAccount: () => false,
  refundSmokeOnFailure: () => {},
}));
jest.mock('./server/storage.js', () => {
  const actual = jest.requireActual('./server/storage.js');
  return {
    ...actual,
    getUserById: async () => ({ id: 'u1', email: 'eqa@example.com', subscriptionTier: 'premium', settings: { aiDataConsent: true } }),
    getProfile: async () => { if (mockProfileThrows) throw new Error('eqa unreadable'); return mockProfile; },
    createOrUpdateProfile: async () => {},
  };
});

process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';
const HAD_DB = process.env.DATABASE_URL;
process.env.DATABASE_URL = HAD_DB || 'postgres://mocked/never-used';
afterAll(() => { if (HAD_DB === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = HAD_DB; });

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const html = fs.readFileSync(path.join(__dirname, 'public/app.html'), 'utf8');
function goalOptions() {
  const m = /<select[^>]*id="wpg-goal"[^>]*>/.exec(html);
  if (!m) throw new Error('no #wpg-goal select');
  const sel = html.slice(m.index, html.indexOf('</select>', m.index));
  return [...sel.matchAll(/<option[^>]*value="([^"]+)"/g)].map((x) => x[1]);
}
const GOALS = goalOptions();
const auth = `Bearer ${jwt.sign({ userId: '00000000-0000-4000-8000-0000000012e3' }, process.env.JWT_SECRET)}`;
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use('/api', require('./api_server'));

const plan = async (goal, daysPerWeek) => {
  const res = await request(app).post('/api/ai/workout-plan').set('Authorization', auth)
    .send({ goal, level: 'intermediate', daysPerWeek, equipment: 'gym', sessionMinutes: 45 });
  expect(res.status).toBe(200);
  expect(res.body.success).toBe(true);
  const w = res.body.plan && res.body.plan.workouts;
  expect(Array.isArray(w) && w.length > 0).toBe(true);
  return res.body;
};
const list = (body) => body.plan.workouts.map((w) => `${w.day}|${String(w.name).toLowerCase()}|${w.sets}|${w.reps}`).join('\n');
const norm = (n) => String(n).toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
  .replace(/\b(fat|loss|lose|weight|muscle|gain|strength|general|fitness|goal|for|build)\b|[_:\-]/g, ' ').replace(/\s+/g, ' ').trim();
const FOOD = /\b(meal|snack|breakfast|lunch|dinner|shake|whey|protein powder|peanut|almond|nut|egg|milk|chicken|beef|fish|bread|oats?|rice|calorie|kcal)\b/i;

const USERS = [
  { label: 'peanut allergy', profile: { allergies: ['peanuts'] } },
  { label: 'vegan diet', profile: { dietaryPreferences: ['vegan'] } },
  { label: 'gluten allergy + vegetarian', profile: { allergies: ['gluten'], dietaryPreferences: ['vegetarian'] } },
  { label: 'unreadable profile', throws: true },
];

beforeEach(() => { mockAi.calls = 0; mockUsage.consumed = 0; });

describe('EQA FM-12/71 W3e/W3f: filtered users get goal-shaped programs (dietGuard path)', () => {
  it('W3e0 the planner offers muscle gain and a fat loss goal', () => {
    expect(GOALS).toContain('muscle_gain');
    expect(GOALS.some((g) => /lose|fat/.test(g))).toBe(true);
  });
  for (const u of USERS) {
    for (const days of [3, 4]) {
      it(`W3e ${u.label}, ${days} days: every pair of planner goals gives a different exercise list`, async () => {
        mockProfile = u.profile || {}; mockProfileThrows = !!u.throws;
        const progs = [];
        for (const g of GOALS) progs.push([g, list(await plan(g, days))]);
        for (let i = 0; i < progs.length; i += 1) {
          for (let j = i + 1; j < progs.length; j += 1) {
            expect(`${progs[i][0]} vs ${progs[j][0]}: ${progs[i][1] === progs[j][1] ? 'SAME' : 'differ'}`)
              .toBe(`${progs[i][0]} vs ${progs[j][0]}: differ`);
          }
        }
      });
    }
    it(`W3e ${u.label}: muscle_gain vs lose_weight differ in exercise NAMES, not only sets or reps`, async () => {
      mockProfile = u.profile || {}; mockProfileThrows = !!u.throws;
      const names = async (g) => new Set((await plan(g, 3)).plan.workouts.map((w) => norm(w.name)));
      const mg = await names('muscle_gain');
      const fl = await names('lose_weight');
      const onlyOne = [...mg].filter((n) => !fl.has(n)).length + [...fl].filter((n) => !mg.has(n)).length;
      expect(onlyOne).toBeGreaterThan(0);
    });
    it(`W3f ${u.label}: food-free, no AI call, no AI credit`, async () => {
      mockProfile = u.profile || {}; mockProfileThrows = !!u.throws;
      for (const g of ['muscle_gain', 'lose_weight']) {
        const body = await plan(g, 3);
        const p = body.plan;
        const text = [p.planName, p.summary, ...p.workouts.map((w) => `${w.name} ${w.notes || ''}`)].join(' ');
        expect(text.match(FOOD) ? text.match(FOOD)[0] : 'food-free').toBe('food-free');
        expect(body.source === 'ai').toBe(false);
      }
      expect(mockAi.calls).toBe(0);
      expect(mockUsage.consumed).toBe(0);
    });
  }
});
