/**
 * PR #297 follow-up: a still-valid JWT for a deleted account must not read or mutate
 * meal plans, workout plans or the weekly review. Live users are unaffected.
 */
jest.mock('./lib/ai-usage', () => ({
  monthKey: () => '2026-12',
  sydneyDay: () => '2026-12-22',
  freeMonthlyLimit: () => 10,
  smokeDailyCap: () => 30,
  isSmokeAccount: () => false,
  smokeUsedToday: jest.fn(async () => 0),
  refundSmokeOnFailure: () => {},
  getUsed: jest.fn(async () => 0),
  increment: jest.fn(async () => {}),
  checkAndConsume: jest.fn(async () => ({ allowed: true, remaining: 9 })),
  refundAiCall: jest.fn(async () => true),
}));

jest.mock('./server/storage.js', () => {
  const actual = jest.requireActual('./server/storage.js');
  return {
    ...actual,
    getUserById: jest.fn(async (id) => ({ id, name: 'Tester', email: 't@example.com', subscriptionTier: 'free', settings: { aiDataConsent: true } })),
    getProfile: jest.fn(async () => ({ age: 30, weight: 80, height: 180 })),
  };
});

const mockQuery = jest.fn(async () => ({ rows: [] }));
jest.mock('pg', () => ({ Pool: class { query(...a) { return mockQuery(...a); } } }));

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';
const tokenFor = (userId, extra) => jwt.sign({ userId, name: 'Tester', ...extra }, JWT_SECRET);

let app;
let storage;

beforeAll(() => {
  storage = require('./server/storage.js');
  const a = express();
  a.use(express.json());
  a.use('/api', require('./api_server'));
  app = a;
});

const liveUser = async (id) => ({ id, name: 'Tester', email: 't@example.com', subscriptionTier: 'free', settings: { aiDataConsent: true } });
beforeEach(() => {
  mockQuery.mockClear();
  // mockReset drops any unconsumed mockImplementationOnce, so one test cannot leak into the next.
  storage.getUserById.mockReset();
  storage.getUserById.mockImplementation(liveUser);
});

const ROUTES = [
  ['get', '/api/meal-plans'],
  ['post', '/api/meal-plans'],
  ['put', '/api/meal-plans/1'],
  ['delete', '/api/meal-plans/1'],
  ['get', '/api/workout-plans'],
  ['post', '/api/workout-plans'],
  ['put', '/api/workout-plans/1'],
  ['delete', '/api/workout-plans/1'],
  ['get', '/api/ai/weekly-review'],
];

const call = (method, url, token) => request(app)[method](url).set('Authorization', `Bearer ${token}`).send({ name: 'Plan', meals: [], exercises: [] });

describe.each(ROUTES)('%s %s', (method, url) => {
  it('401 for a deleted account and never touches data', async () => {
    storage.getUserById.mockImplementationOnce(async () => null);
    const r = await call(method, url, tokenFor('u-gone'));
    expect(r.status).toBe(401);
    expect(r.body).toMatchObject({ success: false, error: 'User not found.' });
    const touched = mockQuery.mock.calls.filter(([sql]) => /meal_plans|workout_plans|meal_logs/i.test(String(sql)));
    expect(touched).toHaveLength(0);
  });

  it('a live user is not rejected', async () => {
    const r = await call(method, url, tokenFor('u-1'));
    expect(r.status).not.toBe(401);
  });

  it('a user lookup error is not turned into a 401', async () => {
    storage.getUserById.mockImplementationOnce(async () => { throw new Error('db down'); });
    const r = await call(method, url, tokenFor('u-1'));
    expect(r.status).not.toBe(401);
  });

  it('a preview session is not rejected by the users lookup', async () => {
    storage.getUserById.mockImplementationOnce(async () => null);
    const r = await call(method, url, tokenFor('u-prev', { preview: true }));
    expect(r.status).not.toBe(401);
  });
});

it('still 401 without a token', async () => {
  const r = await request(app).get('/api/meal-plans');
  expect(r.status).toBe(401);
});
