/**
 * RevenueCat webhook sandbox guard. Storage is mocked, no network.
 */
const mockGetUserById = jest.fn();
const mockUpdateUserSubscription = jest.fn();

jest.mock('pg', () => ({
  Pool: class {
    query() { return Promise.resolve({ rows: [] }); }
  },
}));
jest.mock('./server/storage.js', () => {
  const actual = jest.requireActual('./server/storage.js');
  return {
    ...actual,
    getUserById: (...a) => mockGetUserById(...a),
    updateUserSubscription: (...a) => mockUpdateUserSubscription(...a),
  };
});

const express = require('express');
const request = require('supertest');

const AUTH = 'rc-test-auth';
const app = express();
app.use(express.json());
app.use('/api', require('./api_server'));

const realEnv = { ...process.env };
let logSpy;

function post(event) {
  return request(app).post('/api/revenuecat/webhook').set('Authorization', AUTH).send({ event });
}

beforeEach(() => {
  process.env.REVENUECAT_WEBHOOK_AUTH = AUTH;
  delete process.env.REVENUECAT_ALLOW_SANDBOX;
  mockGetUserById.mockReset();
  mockUpdateUserSubscription.mockReset();
  mockGetUserById.mockResolvedValue({ id: 'u1', email: 'a@example.com', subscriptionTier: 'free' });
  mockUpdateUserSubscription.mockResolvedValue({});
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => logSpy.mockRestore());
afterAll(() => { process.env = realEnv; });

describe('RevenueCat sandbox guard', () => {
  test('PRODUCTION purchase grants premium', async () => {
    const r = await post({ type: 'INITIAL_PURCHASE', environment: 'PRODUCTION', app_user_id: 'u1', expiration_at_ms: 1900000000000 });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true });
    expect(mockUpdateUserSubscription).toHaveBeenCalledTimes(1);
    expect(mockUpdateUserSubscription.mock.calls[0][0]).toBe('u1');
    expect(mockUpdateUserSubscription.mock.calls[0][1]).toBe('premium');
  });

  test('an event with no environment behaves as today', async () => {
    const r = await post({ type: 'RENEWAL', app_user_id: 'u1' });
    expect(r.body).toEqual({ success: true });
    expect(mockUpdateUserSubscription).toHaveBeenCalledTimes(1);
  });

  test('SANDBOX premium event is skipped with 200 and no user read or update', async () => {
    const r = await post({ type: 'INITIAL_PURCHASE', environment: 'SANDBOX', app_user_id: 'u1' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, skipped: 'sandbox' });
    expect(mockGetUserById).not.toHaveBeenCalled();
    expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
  });

  test('SANDBOX EXPIRATION is skipped and does not downgrade a real account', async () => {
    mockGetUserById.mockResolvedValue({ id: 'u1', email: 'a@example.com', subscriptionTier: 'premium' });
    const r = await post({ type: 'EXPIRATION', environment: 'sandbox', app_user_id: 'u1' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, skipped: 'sandbox' });
    expect(mockGetUserById).not.toHaveBeenCalled();
    expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
  });

  test('the skip logs one line without an email address', async () => {
    await post({ type: 'INITIAL_PURCHASE', environment: 'SANDBOX', app_user_id: 'u1' });
    const lines = logSpy.mock.calls.map((c) => c.join(' ')).filter((l) => /revenuecat/.test(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(/@/);
  });

  test('SANDBOX with REVENUECAT_ALLOW_SANDBOX=1 is processed', async () => {
    process.env.REVENUECAT_ALLOW_SANDBOX = '1';
    const r = await post({ type: 'INITIAL_PURCHASE', environment: 'SANDBOX', app_user_id: 'u1' });
    expect(r.body).toEqual({ success: true });
    expect(mockUpdateUserSubscription).toHaveBeenCalledTimes(1);
    expect(mockUpdateUserSubscription.mock.calls[0][1]).toBe('premium');
  });

  test('any other flag value still skips', async () => {
    process.env.REVENUECAT_ALLOW_SANDBOX = 'true';
    const r = await post({ type: 'INITIAL_PURCHASE', environment: 'SANDBOX', app_user_id: 'u1' });
    expect(r.body.skipped).toBe('sandbox');
  });

  test('auth checks still run first', async () => {
    const r = await request(app).post('/api/revenuecat/webhook').set('Authorization', 'wrong').send({ event: { environment: 'SANDBOX' } });
    expect(r.status).toBe(401);
  });
});
