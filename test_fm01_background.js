'use strict';
/**
 * FM-01 background week: the generate response is an honest basic plan,
 * the AI week is a job, and a fallback does not take a credit.
 */

const usage = { consumed: 0, refunded: 0 };
jest.mock('./lib/ai-client', () => ({
  hasProvider: jest.fn(() => true),
  providerName: jest.fn(() => 'xai'),
  chatJson: jest.fn(),
}));
jest.mock('./lib/ai-usage', () => ({
  refundSmokeOnFailure: () => {},
  previewAiAllowance: jest.fn(async () => ({ allowed: true, remaining: 10 })),
  refundAiCall: jest.fn(async () => { usage.refunded += 1; return true; }),
  checkAndConsume: jest.fn(async () => { usage.consumed += 1; return { allowed: true, remaining: 9 }; }),
  recordTokens: jest.fn(async () => 1),
}));
jest.mock('./server/storage.js', () => ({
  getUserById: jest.fn(async () => ({ id: 'u1', settings: { aiDataConsent: true } })),
  getProfile: jest.fn(async () => ({ dietaryPreferences: [], allergies: [] })),
  effectiveTier: () => 'free',
}));

const fs = require('fs');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const aiClient = require('./lib/ai-client');
const aiUsage = require('./lib/ai-usage');
const jobs = require('./lib/meal-plan-job');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';
process.env.MEAL_PLAN_DAY_ATTEMPT_MS = '400';
process.env.MEAL_PLAN_JOB_DEADLINE_MS = '1200';

const token = `Bearer ${jwt.sign({ userId: 'u1' }, process.env.JWT_SECRET)}`;
const app = express();
app.use(express.json());
app.use('/api/meal-plan', require('./meal-planner'));

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
function meal(name, calories) {
  return {
    name,
    ingredients: [{ item: 'Chicken breast', qty: '150g' }, { item: 'Rice', qty: '150g' }],
    calories,
    protein: Math.round(calories / 16),
    carbs: Math.round(calories / 9),
    fat: Math.round(calories / 40),
  };
}
function oneDay(day) {
  return {
    planName: 'AI meal week',
    summary: 'One day',
    days: [{
      day,
      meals: {
        breakfast: meal('Zed breakfast', 500),
        lunch: meal('Zed lunch', 550),
        dinner: meal('Zed dinner', 700),
        snack: meal('Zed snack', 250),
      },
    }],
  };
}
function dayOf(opts) {
  const text = opts && opts.messages && opts.messages[0] ? opts.messages[0].content : '';
  return (String(text).match(/for (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) only/) || [])[1];
}

async function settle(jobId) {
  for (let i = 0; i < 40; i += 1) {
    const res = await request(app).get(`/api/meal-plan/jobs/${jobId}`).set('Authorization', token);
    if (res.body && res.body.status && res.body.status !== 'pending') return res;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('job stayed pending');
}

beforeEach(() => {
  usage.consumed = 0;
  usage.refunded = 0;
  aiClient.chatJson.mockReset();
  aiUsage.checkAndConsume.mockClear();
  aiUsage.refundAiCall.mockClear();
  aiUsage.previewAiAllowance.mockClear();
  jobs._resetForTests();
});

describe('FM-01 instant basic plan and background AI week', () => {
  it('returns a labelled builder week at once, then swaps in an AI week when every day lands', async () => {
    aiClient.chatJson.mockImplementation((opts) => new Promise((resolve) => {
      setTimeout(() => resolve({
        ok: true, provider: 'xai', data: oneDay(dayOf(opts) || 'Monday'), usage: { promptTokens: 11, completionTokens: 7 },
      }), 40);
    }));
    const t0 = Date.now();
    const res = await request(app).post('/api/meal-plan/generate').set('Authorization', token)
      .send({ goal: 'maintain', calories: 2000, protein: 150, days: 7 });
    expect(Date.now() - t0).toBeLessThan(800);
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('builder');
    expect(res.body.job.status).toBe('pending');
    expect(res.body.notice).toMatch(/didn't use an AI credit/);
    expect(res.body.plan.days).toHaveLength(7);
    expect(JSON.stringify(res.body.plan)).not.toContain('Zed breakfast');
    expect(usage.consumed).toBe(1);
    expect(usage.refunded).toBe(0);
    const job = await settle(res.body.job.id);
    expect(job.body.status).toBe('done');
    expect(job.body.source).toBe('ai');
    expect(job.body.notice).toBeUndefined();
    expect(JSON.stringify(job.body.plan)).toContain('Zed breakfast');
    expect(job.body.plan.days).toHaveLength(7);
    expect(new Set(job.body.plan.days.map((d) => d.day))).toEqual(new Set(DAYS));
    expect(usage.consumed).toBe(1);
    expect(usage.refunded).toBe(0);
    expect(job.body.tokensIn).toBe(77);
    expect(job.body.tokensOut).toBe(49);
    expect(aiUsage.recordTokens).toHaveBeenCalledWith('xai', 77, 49);
    expect(JSON.stringify(job.body)).not.toMatch(/"cost":\s*\d/);
    expect(aiClient.chatJson.mock.calls[0][0].reasoningEffort).toBe('none');
    expect(aiClient.chatJson.mock.calls[0][0].budgetMs).toBeUndefined();
  });

  it('a day that misses, including a 429, is retried once and the week stays builder with no charge', async () => {
    const hits = {};
    aiClient.chatJson.mockImplementation(async (opts) => {
      const day = dayOf(opts);
      hits[day] = (hits[day] || 0) + 1;
      if (day === 'Sunday') return { ok: false, status: 429, error: 'rate_limit', usage: { promptTokens: 2, completionTokens: 0 } };
      return { ok: true, provider: 'xai', data: oneDay(day), usage: { promptTokens: 2, completionTokens: 2 } };
    });
    const res = await request(app).post('/api/meal-plan/generate').set('Authorization', token)
      .send({ calories: 2000, protein: 150, days: 7 });
    const job = await settle(res.body.job.id);
    expect(job.body.source).toBe('builder');
    expect(job.body.status).toBe('done');
    expect(job.body.notice).toMatch(/didn't use an AI credit/);
    expect(JSON.stringify(job.body.plan)).not.toContain('Zed breakfast');
    expect(hits.Sunday).toBe(2);
    expect(usage.consumed).toBe(1);
    expect(usage.refunded).toBe(1);
    expect(job.body.remaining).toBe(10);
  });

  it('a day that answers on the retry promotes the whole week and charges once', async () => {
    const hits = {};
    aiClient.chatJson.mockImplementation(async (opts) => {
      const day = dayOf(opts);
      hits[day] = (hits[day] || 0) + 1;
      if (day === 'Friday' && hits[day] === 1) return { ok: false, status: 500, error: 'provider_error' };
      return { ok: true, provider: 'xai', data: oneDay(day), usage: { promptTokens: 1, completionTokens: 1 } };
    });
    const res = await request(app).post('/api/meal-plan/generate').set('Authorization', token)
      .send({ calories: 2000, protein: 150, days: 7 });
    const job = await settle(res.body.job.id);
    expect(job.body.source).toBe('ai');
    expect(hits.Friday).toBe(2);
    expect(usage.consumed).toBe(1);
    expect(usage.refunded).toBe(0);
  });

  it('a hung day past the job deadline keeps the basic plan and does not charge', async () => {
    process.env.MEAL_PLAN_DAY_ATTEMPT_MS = '150';
    process.env.MEAL_PLAN_JOB_DEADLINE_MS = '400';
    aiClient.chatJson.mockImplementation((opts) => {
      if (dayOf(opts) === 'Saturday') return new Promise(() => {});
      return Promise.resolve({ ok: true, provider: 'xai', data: oneDay(dayOf(opts)), usage: { promptTokens: 1, completionTokens: 1 } });
    });
    const res = await request(app).post('/api/meal-plan/generate').set('Authorization', token)
      .send({ calories: 2000, protein: 150, days: 7 });
    expect(res.body.source).toBe('builder');
    const job = await settle(res.body.job.id);
    expect(job.body.status).toBe('done');
    expect(job.body.source).toBe('builder');
    expect(usage.consumed - usage.refunded).toBe(0);
    process.env.MEAL_PLAN_DAY_ATTEMPT_MS = '400';
    process.env.MEAL_PLAN_JOB_DEADLINE_MS = '1200';
  });

  it('three concurrent fallbacks leave the credit counter untouched', async () => {
    aiClient.chatJson.mockResolvedValue({ ok: false, status: 503, error: 'provider_error' });
    const posts = await Promise.all([1, 2, 3].map(() => request(app).post('/api/meal-plan/generate').set('Authorization', token)
      .send({ calories: 2000, protein: 150, days: 7 })));
    expect(posts.every((r) => r.status === 200 && r.body.source === 'builder')).toBe(true);
    const settled = await Promise.all(posts.map((r) => settle(r.body.job.id)));
    expect(settled.every((r) => r.body.source === 'builder' && r.body.remaining === 10)).toBe(true);
    expect(usage.consumed).toBe(3);
    expect(usage.refunded).toBe(3);
  });

  it('a status poll still sees the week after this process forgets the job', async () => {
    const rows = new Map();
    jobs._setStoreForTests(async (sql, params) => {
      const text = String(sql);
      if (/CREATE TABLE/i.test(text)) return { rows: [] };
      if (/INSERT INTO meal_plan_jobs/i.test(text)) {
        rows.set(params[0], {
          id: params[0], user_id: params[1], status: params[2], source: params[3], notice: params[4],
          plan: params[5], basic_plan: params[6], tokens_in: params[7], tokens_out: params[8],
          remaining: params[9], provider: params[10], billed: params[11],
        });
        return { rows: [] };
      }
      if (/UPDATE meal_plan_jobs SET billed/i.test(text)) {
        const row = rows.get(params[0]);
        if (!row || row.user_id !== params[1] || row.billed === true) return { rows: [] };
        row.billed = true;
        return { rows: [{ id: row.id }] };
      }
      if (/FROM meal_plan_jobs/i.test(text)) {
        const row = rows.get(params[0]);
        if (!row || row.user_id !== params[1]) return { rows: [] };
        return { rows: [row] };
      }
      return { rows: [] };
    });
    aiClient.chatJson.mockImplementation(async (opts) => ({
      ok: true, provider: 'xai', data: oneDay(dayOf(opts) || 'Monday'), usage: { promptTokens: 1, completionTokens: 1 },
    }));
    const res = await request(app).post('/api/meal-plan/generate').set('Authorization', token)
      .send({ calories: 2000, protein: 150, days: 7 });
    await settle(res.body.job.id);
    jobs._dropLocal(res.body.job.id);
    const again = await request(app).get(`/api/meal-plan/jobs/${res.body.job.id}`).set('Authorization', token);
    expect(again.status).toBe(200);
    expect(again.body.source).toBe('ai');
    expect(again.body.plan.days).toHaveLength(7);
    expect(JSON.stringify(again.body.plan)).toContain('Zed breakfast');
  });

  it('a job id from another account is not readable', async () => {
    aiClient.chatJson.mockResolvedValue({ ok: false, error: 'provider_error' });
    const res = await request(app).post('/api/meal-plan/generate').set('Authorization', token)
      .send({ calories: 2000, protein: 150, days: 7 });
    const other = `Bearer ${jwt.sign({ userId: 'u2' }, process.env.JWT_SECRET)}`;
    const hidden = await request(app).get(`/api/meal-plan/jobs/${res.body.job.id}`).set('Authorization', other);
    expect(hidden.status).toBe(404);
  });

  it('the client shows the basic plan at once and polls the job onto Home and My Plan', () => {
    const html = fs.readFileSync('public/app.html', 'utf8');
    expect(html).toContain('async function pollMealJob');
    expect(html).toContain("API('/meal-plan/jobs/' + jobId)");
    expect(html).toContain("(ai ? 'AI week' : 'Basic plan')");
    expect(html).toContain("note.id = 'home-generated-notice'");
    expect(html).toContain('id="my-plan-generated"');
    expect(html).toContain('Your AI week is ready.');
    expect(html).toContain("S_activePlan.notice = r.notice || '';");
    const poll = html.slice(html.indexOf('async function pollMealJob'), html.indexOf('function renderMealPlan'));
    expect(poll).toContain('paintHomeMealCard');
    expect(poll).toContain("currentView === 'portal-plan'");
    expect(poll).not.toContain('location.reload');
  });
});
