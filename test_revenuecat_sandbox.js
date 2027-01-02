/**
 * RevenueCat webhook: only PRODUCTION events change the tier. SANDBOX events
 * (TestFlight, App Review) grant a time-limited settings.sandboxPremiumUntil
 * and never touch the Stripe tier or billing fields. Storage is mocked, no network.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';
const mockGetUserById = jest.fn();
const mockUpdateUserSubscription = jest.fn();
const mockSetSandbox = jest.fn();
const mockSetAppStore = jest.fn();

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
    setSandboxPremiumUntil: (...a) => mockSetSandbox(...a),
    setAppStoreBilling: (...a) => mockSetAppStore(...a),
  };
});

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const storage = jest.requireActual('./server/storage.js');

const AUTH = 'rc-test-auth';
const app = express();
app.use(express.json());
app.use('/api', require('./api_server'));

const realEnv = { ...process.env };
let logSpy;

function post(event) {
  return request(app).post('/api/revenuecat/webhook').set('Authorization', AUTH).send({ event });
}
const future = (ms = 3600 * 1000) => Date.now() + ms;

beforeEach(() => {
  process.env.REVENUECAT_WEBHOOK_AUTH = AUTH;
  mockGetUserById.mockReset();
  mockUpdateUserSubscription.mockReset();
  mockSetSandbox.mockReset();
  mockSetAppStore.mockReset();
  mockSetAppStore.mockResolvedValue(undefined);
  mockGetUserById.mockResolvedValue({ id: 'u1', email: 'a@example.com', subscriptionTier: 'free' });
  mockUpdateUserSubscription.mockResolvedValue({});
  mockSetSandbox.mockResolvedValue(undefined);
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => logSpy.mockRestore());
afterAll(() => { process.env = realEnv; });

describe('PRODUCTION events keep today\'s tier behaviour', () => {
  test('PRODUCTION purchase grants premium', async () => {
    const r = await post({ type: 'INITIAL_PURCHASE', environment: 'PRODUCTION', app_user_id: 'u1', expiration_at_ms: 1900000000000 });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true });
    expect(mockUpdateUserSubscription).toHaveBeenCalledTimes(1);
    expect(mockUpdateUserSubscription.mock.calls[0][0]).toBe('u1');
    expect(mockUpdateUserSubscription.mock.calls[0][1]).toBe('premium');
    expect(mockSetSandbox).not.toHaveBeenCalled();
  });

  test('PRODUCTION EXPIRATION downgrades to free', async () => {
    mockGetUserById.mockResolvedValue({ id: 'u1', email: 'a@example.com', subscriptionTier: 'premium' });
    const r = await post({ type: 'EXPIRATION', environment: ' production ', app_user_id: 'u1' });
    expect(r.body).toEqual({ success: true });
    expect(mockUpdateUserSubscription).toHaveBeenCalledTimes(1);
    expect(mockUpdateUserSubscription.mock.calls[0][1]).toBe('free');
    expect(mockSetSandbox).not.toHaveBeenCalled();
  });
});

describe('PRODUCTION events persist settings.appStoreBilling', () => {
  test.each(['INITIAL_PURCHASE', 'RENEWAL', 'PRODUCT_CHANGE', 'UNCANCELLATION', 'SUBSCRIPTION_EXTENDED'])('%s sets it active', async (type) => {
    const r = await post({ type, environment: 'PRODUCTION', app_user_id: 'u1', expiration_at_ms: 1900000000000, product_id: 'fm.premium.monthly' });
    expect(r.status).toBe(200);
    expect(mockSetAppStore).toHaveBeenCalledWith('u1', { active: true, expiresAtMs: 1900000000000, productId: 'fm.premium.monthly' });
  });

  test('a renewal on an already premium account still refreshes it', async () => {
    mockGetUserById.mockResolvedValue({ id: 'u1', email: 'a@example.com', subscriptionTier: 'premium' });
    await post({ type: 'RENEWAL', environment: 'PRODUCTION', app_user_id: 'u1', expiration_at_ms: 1900000000000 });
    expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
    expect(mockSetAppStore).toHaveBeenCalledTimes(1);
  });

  test('EXPIRATION clears it (active false)', async () => {
    mockGetUserById.mockResolvedValue({ id: 'u1', email: 'a@example.com', subscriptionTier: 'premium' });
    await post({ type: 'EXPIRATION', environment: 'PRODUCTION', app_user_id: 'u1', expiration_at_ms: 1700000000000 });
    expect(mockSetAppStore.mock.calls[0][1].active).toBe(false);
  });

  test('CANCELLATION keeps it active until expiry (no write)', async () => {
    mockGetUserById.mockResolvedValue({ id: 'u1', email: 'a@example.com', subscriptionTier: 'premium' });
    await post({ type: 'CANCELLATION', environment: 'PRODUCTION', app_user_id: 'u1', expiration_at_ms: 1900000000000 });
    expect(mockSetAppStore).not.toHaveBeenCalled();
    expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
  });

  test('SANDBOX events never write it', async () => {
    await post({ type: 'INITIAL_PURCHASE', environment: 'SANDBOX', app_user_id: 'u1', expiration_at_ms: future() });
    await post({ type: 'EXPIRATION', environment: 'SANDBOX', app_user_id: 'u1' });
    expect(mockSetAppStore).not.toHaveBeenCalled();
  });

  test('missing environment never writes it', async () => {
    await post({ type: 'INITIAL_PURCHASE', app_user_id: 'u1', expiration_at_ms: future() });
    expect(mockSetAppStore).not.toHaveBeenCalled();
  });
});

describe('missing or unknown environment changes nothing', () => {
  test.each([
    ['missing', undefined],
    ['empty', ''],
    ['unknown', 'STAGING'],
  ])('%s environment: no user read, no tier change, no entitlement', async (_n, environment) => {
    const r = await post({ type: 'RENEWAL', environment, app_user_id: 'u1', expiration_at_ms: future() });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, skipped: 'environment' });
    expect(mockGetUserById).not.toHaveBeenCalled();
    expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
    expect(mockSetSandbox).not.toHaveBeenCalled();
  });

  test('the skip logs one line without an email address', async () => {
    await post({ type: 'INITIAL_PURCHASE', app_user_id: 'u1' });
    const lines = logSpy.mock.calls.map((c) => c.join(' ')).filter((l) => /revenuecat/.test(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(/@/);
  });
});

describe('SANDBOX events grant a separate time-limited entitlement', () => {
  test('SANDBOX purchase stores sandboxPremiumUntil and never changes the tier', async () => {
    const exp = future();
    const r = await post({ type: 'INITIAL_PURCHASE', environment: 'sandbox', app_user_id: 'u1', expiration_at_ms: exp });
    expect(r.status).toBe(200);
    expect(mockSetSandbox).toHaveBeenCalledTimes(1);
    expect(mockSetSandbox).toHaveBeenCalledWith('u1', exp);
    expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
  });

  test('SANDBOX purchase without expiration_at_ms grants nothing open-ended', async () => {
    await post({ type: 'INITIAL_PURCHASE', environment: 'SANDBOX', app_user_id: 'u1' });
    expect(mockSetSandbox).not.toHaveBeenCalled();
    expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
  });

  test('SANDBOX purchase with an expiration already in the past grants nothing', async () => {
    await post({ type: 'RENEWAL', environment: 'SANDBOX', app_user_id: 'u1', expiration_at_ms: Date.now() - 1000 });
    expect(mockSetSandbox).not.toHaveBeenCalled();
    expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
  });

  test('SANDBOX EXPIRATION clears only the sandbox entitlement and never downgrades a real tier', async () => {
    mockGetUserById.mockResolvedValue({ id: 'u1', email: 'a@example.com', subscriptionTier: 'premium' });
    const r = await post({ type: 'EXPIRATION', environment: 'SANDBOX', app_user_id: 'u1' });
    expect(r.status).toBe(200);
    expect(mockSetSandbox).toHaveBeenCalledWith('u1', null);
    expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
  });

  test('SANDBOX CANCELLATION changes nothing (expiry ends it at read time)', async () => {
    await post({ type: 'CANCELLATION', environment: 'SANDBOX', app_user_id: 'u1', expiration_at_ms: future() });
    expect(mockSetSandbox).not.toHaveBeenCalled();
    expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
  });

  test('REVENUECAT_ALLOW_SANDBOX no longer has any effect', async () => {
    process.env.REVENUECAT_ALLOW_SANDBOX = '1';
    await post({ type: 'INITIAL_PURCHASE', environment: 'SANDBOX', app_user_id: 'u1', expiration_at_ms: future() });
    expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
    delete process.env.REVENUECAT_ALLOW_SANDBOX;
    expect(require('fs').readFileSync(require('path').join(__dirname, 'api_server.js'), 'utf8')).not.toContain('REVENUECAT_ALLOW_SANDBOX');
  });

  test('the log line carries no email address', async () => {
    await post({ type: 'INITIAL_PURCHASE', environment: 'SANDBOX', app_user_id: 'u1', expiration_at_ms: future() });
    const lines = logSpy.mock.calls.map((c) => c.join(' ')).filter((l) => /revenuecat/.test(l));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).not.toMatch(/@/);
  });

  test('webhook auth: exact match passes, any other length or value is 401, unconfigured is 503', async () => {
    const send = (auth) => request(app).post('/api/revenuecat/webhook').set('Authorization', auth).send({ event: { environment: 'SANDBOX' } });
    expect((await send(AUTH)).status).toBe(200);
    expect((await send(`${AUTH}x`)).status).toBe(401);
    expect((await send('x')).status).toBe(401);
    expect((await send('rc-test-autH')).status).toBe(401);
    const noHeader = await request(app).post('/api/revenuecat/webhook').send({ event: {} });
    expect(noHeader.status).toBe(401);
    delete process.env.REVENUECAT_WEBHOOK_AUTH;
    expect((await send(AUTH)).status).toBe(503);
  });

  test('auth checks still run first', async () => {
    const r = await request(app).post('/api/revenuecat/webhook').set('Authorization', 'wrong').send({ event: { environment: 'SANDBOX' } });
    expect(r.status).toBe(401);
  });
});

describe('the sandbox entitlement lifts the cap like Premium, with the stored tier unchanged', () => {
  const realUser = (settings, tier = 'free') => ({ id: 'u1', subscriptionTier: tier, settings });

  test('active sandbox entitlement: effective tier is premium, stored tier stays free', () => {
    const u = realUser({ sandboxPremiumUntil: new Date(future()).toISOString() });
    expect(storage.effectiveTier(u)).toBe('premium');
    expect(u.subscriptionTier).toBe('free');
  });

  test('expired sandbox entitlement restores the free cap', () => {
    expect(storage.effectiveTier(realUser({ sandboxPremiumUntil: new Date(Date.now() - 1000).toISOString() }))).toBe('free');
    expect(storage.effectiveTier(realUser({ sandboxPremiumUntil: 'not-a-date' }))).toBe('free');
    expect(storage.effectiveTier(realUser({}))).toBe('free');
  });

  test('a real paid tier is untouched by the sandbox field, and comp still works', () => {
    expect(storage.effectiveTier(realUser({ sandboxPremiumUntil: new Date(Date.now() - 1000).toISOString() }, 'premium'))).toBe('premium');
    expect(storage.effectiveTier(realUser({ compPremiumUntil: new Date(future()).toISOString() }))).toBe('premium');
  });

  test('sandbox access is not a Stripe or App Store subscription: no Manage or Cancel', () => {
    const u = realUser({ sandboxPremiumUntil: new Date(future()).toISOString() });
    expect(storage.billingSources(u)).toEqual({ hasStripeSubscription: false, hasAppStoreSubscription: false });
  });

  test('/api/ai/usage style check: the route reads effectiveTier, so free limit lifts and returns on expiry', async () => {
    const token = jwt.sign({ userId: 'u1', name: 'n', email: 'a@example.com', role: 'client' }, process.env.JWT_SECRET);
    mockGetUserById.mockResolvedValue(realUser({ sandboxPremiumUntil: new Date(future()).toISOString() }));
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.body.user.subscriptionTier).toBe('premium');
    expect(me.body.user.hasStripeSubscription).toBe(false);
    expect(me.body.user.hasAppStoreSubscription).toBe(false);
    mockGetUserById.mockResolvedValue(realUser({ sandboxPremiumUntil: new Date(Date.now() - 5).toISOString() }));
    const later = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(later.body.user.subscriptionTier).toBe('free');
  });
});

describe('hasStripeSubscription rule (stored data only)', () => {
  const b = (u) => storage.billingSources(u);

  test('active or trialing consumer Stripe status', () => {
    expect(b({ subscriptionTier: 'premium', settings: { consumerBilling: { status: 'active' } } }).hasStripeSubscription).toBe(true);
    expect(b({ subscriptionTier: 'premium', settings: { consumerBilling: { status: 'trialing' } } }).hasStripeSubscription).toBe(true);
  });

  test('Coach subscriber with a subscription id', () => {
    const s = b({ subscriptionTier: 'free', stripeCustomerId: 'cus_1', settings: { coach: { tier: 'active', subscriptionId: 'sub_1' } } });
    expect(s).toEqual({ hasStripeSubscription: true, hasAppStoreSubscription: false });
  });

  test('a Stripe customer id alone is never a live Stripe subscription', () => {
    expect(b({ subscriptionTier: 'premium', stripeCustomerId: 'cus_1', settings: {} }).hasStripeSubscription).toBe(false);
  });

  test('iOS (RevenueCat) subscriber: paid tier, no Stripe signal', () => {
    expect(b({ subscriptionTier: 'premium', settings: {} })).toEqual({ hasStripeSubscription: false, hasAppStoreSubscription: true });
  });

  test('comped user and free user see neither', () => {
    const comp = { subscriptionTier: 'free', settings: { compPremiumUntil: new Date(future()).toISOString() } };
    expect(b(comp)).toEqual({ hasStripeSubscription: false, hasAppStoreSubscription: false });
    expect(b({ subscriptionTier: 'free', stripeCustomerId: 'cus_1', settings: { consumerBilling: { status: 'canceled' } } })).toEqual({ hasStripeSubscription: false, hasAppStoreSubscription: false });
  });
});
