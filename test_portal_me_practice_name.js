'use strict';
// /portal/me coach practice name lookup (pt.practiceName): sanitised when present,
// absent when the coach has none, and a lookup error never fails the request.

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const USER = '11111111-1111-4111-8111-111111111111';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';

const fixture = { pt: [{ name: 'Pat Trainer', email: 'pat@example.test', pt_id: 'pt-1' }] };

jest.mock('pg', () => {
  class Pool {
    query(...args) { return mockQuery(...args); }
    end() { return Promise.resolve(); }
  }
  return { Pool };
});

jest.mock('./server/storage.js', () => ({
  createUser: jest.fn(),
  getUserByEmail: jest.fn(),
  getUserById: jest.fn(async () => ({ id: '11111111-1111-4111-8111-111111111111', name: 'Casey', email: 'casey@example.test', subscriptionTier: 'pro' })),
  updateUserSubscription: jest.fn(),
  setAIDataConsent: jest.fn(),
  effectiveTier: (u) => (u && u.subscriptionTier ? String(u.subscriptionTier) : 'free'),
  consumerBillingFromUser: () => ({}),
  createOrUpdateProfile: jest.fn(),
  getProfile: jest.fn(async () => null),
  logMeal: jest.fn(),
  getMealLogsByDate: jest.fn(),
  getMealLogsForPeriod: jest.fn(async () => []),
  logWorkout: jest.fn(),
  getWorkoutLogsByDate: jest.fn(),
  getRecentWorkouts: jest.fn(async () => []),
  logProgress: jest.fn(),
  getProgressHistory: jest.fn(async () => []),
  trackEvent: jest.fn(),
  getFunnelStats: jest.fn(),
  db: {},
  schema: {},
}));

function mockQuery(sql) {
  if (String(sql).includes('pt_clients')) return Promise.resolve({ rows: fixture.pt });
  return Promise.resolve({ rows: [] });
}

const coachStore = require('./lib/coach-store');
const app = express();
app.use(express.json());
app.use('/api', require('./api_server'));

const auth = () => 'Bearer ' + jwt.sign({ userId: USER, name: 'Casey', email: 'casey@example.test', role: 'client' }, process.env.JWT_SECRET);
const get = () => request(app).get('/api/portal/me').set('Authorization', auth());

describe('GET /api/portal/me pt.practiceName', () => {
  afterEach(() => jest.restoreAllMocks());

  it('includes a tag-stripped practice name for a linked client', async () => {
    const spy = jest.spyOn(coachStore, 'publicInviteBranding')
      .mockResolvedValue({ practiceName: '<b>Alex</b> Strength <script>x</script>Studio' });
    const res = await get();
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledWith('pt-1');
    expect(res.body.pt.name).toBe('Pat Trainer');
    expect(res.body.pt.practiceName).toBe('Alex Strength xStudio');
    expect(res.body.pt.practiceName).not.toMatch(/[<>]/);
  });

  it('omits practiceName when the coach has none', async () => {
    for (const br of [null, { practiceName: '' }, { practiceName: '  <i></i> ' }]) {
      jest.spyOn(coachStore, 'publicInviteBranding').mockResolvedValue(br);
      const res = await get();
      expect(res.status).toBe(200);
      expect(res.body.pt).toBeTruthy();
      expect(res.body.pt).not.toHaveProperty('practiceName');
      expect(res.body.pt.name).toBe('Pat Trainer');
    }
  });

  it('still returns 200 without practiceName when the lookup throws', async () => {
    jest.spyOn(coachStore, 'publicInviteBranding').mockRejectedValue(new Error('db down'));
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.pt).not.toHaveProperty('practiceName');
    expect(res.body.pt.email).toBe('pat@example.test');
  });
});
