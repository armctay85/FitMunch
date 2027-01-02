/**
 * Billing-source matrix, server side: billingSources() and /api/auth/me for the 8 cases,
 * plus the appStoreBilling edge rules. Storage reads are mocked, no network.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';
const mockGetUserById = jest.fn();

jest.mock('pg', () => ({
  Pool: class {
    query() { return Promise.resolve({ rows: [] }); }
  },
}));
jest.mock('./server/storage.js', () => {
  const actual = jest.requireActual('./server/storage.js');
  return { ...actual, getUserById: (...a) => mockGetUserById(...a) };
});

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const storage = jest.requireActual('./server/storage.js');
const { CASES } = require('./fm_billing_source_cases');

const app = express();
app.use(express.json());
app.use('/api', require('./api_server'));

describe('billing-source matrix (8 cases)', () => {
  test.each(Object.keys(CASES))('%s: billingSources', (name) => {
    const c = CASES[name];
    expect(storage.billingSources(c.user)).toEqual({ hasStripeSubscription: c.stripe, hasAppStoreSubscription: c.app });
  });

  test.each(Object.keys(CASES))('%s: /api/auth/me', async (name) => {
    const c = CASES[name];
    mockGetUserById.mockResolvedValue({ email: 'a@example.com', name: 'A', ...c.user });
    const token = jwt.sign({ userId: c.user.id, name: 'A', email: 'a@example.com', role: 'client' }, process.env.JWT_SECRET);
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.hasStripeSubscription).toBe(c.stripe);
    expect(me.body.user.hasAppStoreSubscription).toBe(c.app);
  });
});

describe('billing-source edge rules', () => {
  const b = (u) => storage.billingSources(u);
  const past = new Date(Date.now() - 1000).toISOString();
  const soon = new Date(Date.now() + 3600 * 1000).toISOString();

  test('a Stripe customer id never makes a Stripe subscription', () => {
    expect(b({ subscriptionTier: 'premium', stripeCustomerId: 'cus_x', settings: {} }).hasStripeSubscription).toBe(false);
    expect(b({ subscriptionTier: 'free', stripeCustomerId: 'cus_x', settings: { consumerBilling: { status: 'canceled' } } }).hasStripeSubscription).toBe(false);
  });

  test('trialing counts, canceled and unpaid do not', () => {
    const s = (status) => b({ subscriptionTier: 'premium', settings: { consumerBilling: { status }, appStoreBilling: { active: false } } }).hasStripeSubscription;
    expect(s('trialing')).toBe(true);
    expect(s('canceled')).toBe(false);
    expect(s('unpaid')).toBe(false);
  });

  test('an explicit appStoreBilling.active false is not active, even with a paid tier and no Stripe', () => {
    expect(b({ subscriptionTier: 'premium', settings: { appStoreBilling: { active: false } } })).toEqual({ hasStripeSubscription: false, hasAppStoreSubscription: false });
  });

  test('appStoreBilling past its expiresAt is not active', () => {
    expect(b({ subscriptionTier: 'premium', settings: { appStoreBilling: { active: true, expiresAt: past } } }).hasAppStoreSubscription).toBe(false);
    expect(b({ subscriptionTier: 'premium', settings: { appStoreBilling: { active: true, expiresAt: soon } } }).hasAppStoreSubscription).toBe(true);
    expect(b({ subscriptionTier: 'premium', settings: { appStoreBilling: { active: true } } }).hasAppStoreSubscription).toBe(true);
  });

  test('the settings value may arrive as a JSON string', () => {
    expect(b({ subscriptionTier: 'premium', settings: JSON.stringify({ appStoreBilling: { active: true, expiresAt: soon } }) }).hasAppStoreSubscription).toBe(true);
  });

  test('Coach: needs a subscription id and a live tier (trial, active, past_due)', () => {
    const c = (coach) => b({ subscriptionTier: 'free', settings: { coach } }).hasStripeSubscription;
    expect(c({ subscriptionId: 'sub_1', tier: 'trial' })).toBe(true);
    expect(c({ subscriptionId: 'sub_1', tier: 'active' })).toBe(true);
    expect(c({ subscriptionId: 'sub_1', tier: 'past_due' })).toBe(true);
    expect(c({ subscriptionId: 'sub_1', tier: 'canceled' })).toBe(false);
    expect(c({ tier: 'active' })).toBe(false);
  });

  test('sandbox access keeps the stored tier free and gets neither', () => {
    expect(b({ subscriptionTier: 'free', settings: { sandboxPremiumUntil: soon } })).toEqual({ hasStripeSubscription: false, hasAppStoreSubscription: false });
  });
});
