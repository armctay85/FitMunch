/**
 * FM-01: POST /api/ai/workout-plan must reach the AI with reasoning_effort "none"
 * (same as the meal plan) so grok-4.3 answers inside the 15 s provider cap.
 * Deleted-account auth leak: GET /api/ai/usage must 401 for a deleted user's JWT.
 * Offline: https.request is stubbed, the real ai-client runs.
 */
jest.mock('./lib/ai-usage', () => ({
  monthKey: () => '2026-12',
  sydneyDay: () => '2026-12-22',
  freeMonthlyLimit: () => 10,
  smokeDailyCap: () => 30,
  isSmokeAccount: ({ userId } = {}) => String(userId) === 'smoke-1',
  smokeUsedToday: jest.fn(async () => 2),
  refundSmokeOnFailure: () => {},
  getUsed: jest.fn(async () => 3),
  increment: jest.fn(async () => {}),
  checkAndConsume: jest.fn(async () => ({ allowed: true, remaining: 9 })),
  refundAiCall: jest.fn(async () => true),
}));

jest.mock('./server/storage.js', () => {
  const actual = jest.requireActual('./server/storage.js');
  return {
    ...actual,
    getUserById: jest.fn(async (id) => ({
      id, name: 'Tester', email: 't@example.com', subscriptionTier: 'free', settings: { aiDataConsent: true },
    })),
    getProfile: jest.fn(async () => ({ age: 30, weight: 80, height: 180, goal: 'muscle_gain' })),
  };
});

jest.mock('pg', () => ({ Pool: class { query() { return Promise.resolve({ rows: [] }); } } }));

const https = require('https');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';
const tokenFor = (userId, extra) => jwt.sign({ userId, name: 'Tester', ...extra }, JWT_SECRET);

const ENV = { ...process.env };
let app;
let storage;
let aiUsage;
let httpsSpy;
let sent;

const program = {
  planName: 'AI Strength',
  summary: 'Three day program',
  level: 'intermediate',
  frequency: 3,
  workouts: [1, 2, 3].flatMap((day) => [
    { day, name: `Lift ${day}A`, sets: 4, reps: '8-10', rest: 90 },
    { day, name: `Lift ${day}B`, sets: 3, reps: '10-12', rest: 60 },
  ]),
};

// Stubs https.request. handler(opts) returns { status, body }.
function stubHttps(handler) {
  sent = [];
  httpsSpy = jest.spyOn(https, 'request').mockImplementation((opts, cb) => {
    const entry = { host: opts.hostname, path: opts.path, body: null };
    sent.push(entry);
    const req = {
      on() { return req; },
      write(b) { entry.body = b; return true; },
      end(b) {
        if (b !== undefined && typeof b !== 'function') entry.body = b;
        const out = handler(opts);
        setImmediate(() => {
          cb({
            statusCode: out.status,
            on(ev, fn) {
              if (ev === 'data') fn(Buffer.from(JSON.stringify(out.body || {})));
              if (ev === 'end') fn();
            },
          });
        });
      },
      destroy() {},
      setTimeout() {},
      setHeader() {},
    };
    return req;
  });
}

const xaiAnswer = (data) => ({ status: 200, body: { choices: [{ message: { content: JSON.stringify(data) } }] } });

beforeAll(() => {
  for (const k of ['XAI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GROK_CHAT_MODEL']) delete process.env[k];
  process.env.XAI_API_KEY = 'xai-test-key';
  storage = require('./server/storage.js');
  aiUsage = require('./lib/ai-usage');
  const a = express();
  a.use(express.json());
  a.use('/api', require('./api_server'));
  app = a;
});

afterEach(() => {
  if (httpsSpy) httpsSpy.mockRestore();
  httpsSpy = null;
  aiUsage.refundAiCall.mockClear();
});

afterAll(() => {
  process.env = { ...ENV };
});

describe('POST /api/ai/workout-plan (FM-01)', () => {
  const post = () => request(app)
    .post('/api/ai/workout-plan')
    .set('Authorization', `Bearer ${tokenFor('u-1')}`)
    .send({ goal: 'muscle_gain', daysPerWeek: 3, equipment: 'gym' });

  it('sends reasoning_effort none to grok-4.3 and serves the AI program', async () => {
    stubHttps(() => xaiAnswer(program));
    const r = await post();
    expect(r.status).toBe(200);
    expect(r.body.source).not.toBe('builder');
    // API JSON strips the provider name, so the AI answer is proven by its plan.
    expect(r.body.notice).toBeUndefined();
    expect(r.body.plan.planName).toBe('AI Strength');
    expect(r.body.plan.workouts).toHaveLength(6);
    expect(aiUsage.refundAiCall).not.toHaveBeenCalled();
    const xai = sent.filter((e) => e.host === 'api.x.ai' && e.path === '/v1/chat/completions');
    expect(xai).toHaveLength(1);
    const body = JSON.parse(xai[0].body);
    expect(body.model).toBe('grok-4.3');
    expect(body.reasoning_effort).toBe('none');
  });

  it('leaves a concurrent xAI chat call from another route untouched', async () => {
    stubHttps(() => xaiAnswer(program));
    const aiClient = require('./lib/ai-client');
    const [r] = await Promise.all([
      post(),
      aiClient.chatJson({ messages: [{ role: 'user', content: 'x' }], route: '/ai/chat' }),
    ]);
    expect(r.status).toBe(200);
    const bodies = sent.map((e) => JSON.parse(e.body));
    expect(bodies.filter((b) => b.reasoning_effort === 'none')).toHaveLength(1);
    expect(bodies.filter((b) => !('reasoning_effort' in b))).toHaveLength(1);
  });

  it('serves the builder with its notice and refunds the credit when the AI fails', async () => {
    stubHttps(() => ({ status: 500, body: { error: 'down' } }));
    const r = await post();
    expect(r.status).toBe(200);
    expect(r.body.source).toBe('builder');
    expect(r.body.provider).toBeNull();
    expect(r.body.notice).toMatch(/AI didn't answer/);
    expect(r.body.plan).toBeTruthy();
    expect(aiUsage.refundAiCall).toHaveBeenCalledTimes(1);
  });
});

describe('GET /api/ai/usage for a deleted account', () => {
  const get = (token) => request(app).get('/api/ai/usage').set('Authorization', `Bearer ${token}`);
  const deleted = () => storage.getUserById.mockImplementationOnce(async () => null);

  it('401 for a deleted normal account', async () => {
    deleted();
    const r = await get(tokenFor('u-gone'));
    expect(r.status).toBe(401);
    expect(r.body.success).toBe(false);
    expect(r.body.used).toBeUndefined();
  });

  it('401 for a deleted smoke account', async () => {
    deleted();
    const r = await get(tokenFor('smoke-1'));
    expect(r.status).toBe(401);
    expect(r.body.used).toBeUndefined();
  });

  it('200 for existing normal and smoke accounts, shape unchanged', async () => {
    const n = await get(tokenFor('u-1'));
    expect(n.status).toBe(200);
    expect(n.body).toMatchObject({ success: true, used: 3, limit: 10, remaining: 7, tier: 'free', month: '2026-12' });
    const s = await get(tokenFor('smoke-1'));
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ success: true, used: 2, limit: 30, remaining: 28, tier: 'smoke', period: 'day' });
  });

  it('a user lookup error is not turned into a 401', async () => {
    storage.getUserById.mockImplementationOnce(async () => { throw new Error('db down'); });
    const r = await get(tokenFor('u-1'));
    expect(r.status).toBe(200);
  });

  it('still fails closed with 503 when the counter cannot be read', async () => {
    aiUsage.getUsed.mockResolvedValueOnce(null);
    const r = await get(tokenFor('u-1'));
    expect(r.status).toBe(503);
  });

  it('coach preview sessions are not rejected by a missing users row', async () => {
    deleted();
    const r = await get(tokenFor('u-prev', { preview: true }));
    expect(r.status).toBe(200);
  });
});
