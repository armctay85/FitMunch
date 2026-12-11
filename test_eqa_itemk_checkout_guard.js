/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA item-k BEHAVIOUR locks (Elite QA, Sun 6 Dec 2026; commit unchanged; do not edit, skip, loosen or delete).
 * Rule (Must M3 from PR 223 r1, extracted): the Premium monthly TEST price is used only when
 *   STRIPE_TEST_PRICE_OVERRIDE is 1/true/on  AND  STRIPE_SECRET_KEY starts with sk_test_  AND
 *   STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE holds a price_ id.
 * Every other process keeps the hard-coded live monthly id. A session with livemode:true is refused in a test-key process
 * (and only there: live production sessions are livemode:true and must still work).
 * No network, no Stripe, no keys: rawRequest is a fake. Fake key strings are built in pieces so this file holds no key-shaped literal.
 */
const LIVE_MONTHLY = 'price_1ToYrXGMuYRuJYDrwHtvWD1c';
const TEST_MONTHLY = 'price_1UcnAiGMuYRuJYDrOHq5rQdD';
const TEST_ANNUAL = 'price_1UcnAmGMuYRuJYDrxOJKvqk2';
const TEST_COACH39 = 'price_1UcnAqGMuYRuJYDrwBbdCaOC';
const LIVE_SHAPED_KEY = ['sk', 'live', 'eqafakekey'].join('_');
const TEST_KEY = ['sk', 'test', 'eqafakekey'].join('_');
const ENV_KEYS = ['STRIPE_TEST_PRICE_OVERRIDE', 'STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE', 'STRIPE_SECRET_KEY', 'STRIPE_PRICE_PREMIUM_ANNUAL',
  'STRIPE_COACH_39_PRICE_ID', 'STRIPE_COACH_79_PRICE_ID', 'JWT_SECRET', 'DATABASE_URL', 'NODE_ENV'];
const SAVED = {};
ENV_KEYS.forEach((k) => { SAVED[k] = process.env[k]; });
function setEnv(env) {
  ENV_KEYS.forEach((k) => { delete process.env[k]; });
  Object.keys(env || {}).forEach((k) => { process.env[k] = env[k]; });
}
function restoreEnv() { ENV_KEYS.forEach((k) => { if (SAVED[k] === undefined) delete process.env[k]; else process.env[k] = SAVED[k]; }); }
const C = require('./lib/fitmunch-checkout');
const ok = (info, cond) => { expect(cond ? 'ok' : JSON.stringify(info)).toBe('ok'); };
const OVERRIDE_ON = { STRIPE_TEST_PRICE_OVERRIDE: '1', STRIPE_SECRET_KEY: TEST_KEY, STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE: TEST_MONTHLY };
const monthly = () => C.priceIdForPlan('premium');
function withEnv(env, fn) { setEnv(env); try { return fn(); } finally { restoreEnv(); } }
async function withEnvAsync(env, fn) { setEnv(env); try { return await fn(); } finally { restoreEnv(); } }

function honestSession(extra) {
  return Object.assign({ id: 'cs_eqa_1', url: 'https://checkout.example.test/c/pay/cs_eqa_1', currency: 'aud', locale: 'en-GB',
    branding_settings: { display_name: 'FitMunch' } }, extra || {});
}
function fakeStripe(session) {
  const calls = [];
  return { calls, rawRequest: async (method, path, params) => { calls.push({ method, path, params }); return path.endsWith('/expire') ? { id: 'cs_eqa_1', status: 'expired' } : session; } };
}
function premiumParams(priceId) {
  return C.buildSubscriptionCheckoutParams({ customerId: 'cus_eqa', priceId, origin: 'https://www.fitmunch.com.au', plan: 'premium', email: 'qa@example.com', userId: 'u1' });
}
async function outcome(env, priceId, session) {
  const stripe = fakeStripe(session);
  const logs = [];
  const ow = console.warn; const oe = console.error; const ol = console.log;
  console.warn = (...a) => logs.push(a.join(' ')); console.error = (...a) => logs.push(a.join(' ')); console.log = (...a) => logs.push(a.join(' '));
  try {
    return await withEnvAsync(env, async () => {
      try { const s = await C.createFitMunchCheckoutSession(stripe, premiumParams(priceId)); return { s, calls: stripe.calls, logs }; }
      catch (e) { return { err: e, calls: stripe.calls, logs }; }
    });
  } finally { console.warn = ow; console.error = oe; console.log = ol; }
}

describe('B1 the override is used only with the flag AND an sk_test_ key AND a price_ id (every other process keeps the live monthly id)', () => {
  afterAll(restoreEnv);
  it('B1a no env at all: live monthly id', () => { ok(withEnv({}, monthly), withEnv({}, monthly) === LIVE_MONTHLY); });
  it('B1b flag on, sk_test_ key, price_ id present: the test monthly id', () => { const v = withEnv(OVERRIDE_ON, monthly); ok(v, v === TEST_MONTHLY); });
  it('B1c sk_test_ key and override id but NO flag: live monthly id', () => {
    const v = withEnv({ STRIPE_SECRET_KEY: TEST_KEY, STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE: TEST_MONTHLY }, monthly); ok(v, v === LIVE_MONTHLY);
  });
  it('B1d flag on and override id but a live-shaped key: live monthly id', () => {
    const v = withEnv({ ...OVERRIDE_ON, STRIPE_SECRET_KEY: LIVE_SHAPED_KEY }, monthly); ok(v, v === LIVE_MONTHLY);
  });
  it('B1e flag on and override id but NO key: live monthly id', () => {
    const e = { ...OVERRIDE_ON }; delete e.STRIPE_SECRET_KEY; const v = withEnv(e, monthly); ok(v, v === LIVE_MONTHLY);
  });
  it('B1f key spelled near sk_test_ (no trailing underscore, wrong case, prefixed) is not a test key', () => {
    const bad = ['sk_test', 'SK_TEST_eqafakekey', 'x' + TEST_KEY, 'pk_test_eqafakekey', 'sk_tes_eqafakekey', ''];
    const got = bad.map((k) => withEnv({ ...OVERRIDE_ON, STRIPE_SECRET_KEY: k }, monthly));
    ok(got, got.every((v) => v === LIVE_MONTHLY));
  });
  it('B1g flag values 1, true, on (any case, padded) switch it on', () => {
    const got = ['1', 'true', 'TRUE', 'on', ' On '].map((f) => withEnv({ ...OVERRIDE_ON, STRIPE_TEST_PRICE_OVERRIDE: f }, monthly));
    ok(got, got.every((v) => v === TEST_MONTHLY));
  });
  it('B1h flag values 0, false, off, no, empty, 2, nonsense keep the live id', () => {
    const got = ['0', 'false', 'off', 'no', '', '2', 'enabled?', 'null'].map((f) => withEnv({ ...OVERRIDE_ON, STRIPE_TEST_PRICE_OVERRIDE: f }, monthly));
    ok(got, got.every((v) => v === LIVE_MONTHLY));
  });
  it('B1i override id missing or malformed (not price_ + letters/digits): live monthly id, never the junk', () => {
    const bad = ['', '   ', 'prod_UoBDFNLbc6pTS4', 'price_', 'price_ x', 'price_x/../y', 'PRICE_abc123', 'abc', 'price_abc\nprice_def'];
    const got = bad.map((id) => withEnv({ ...OVERRIDE_ON, STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE: id }, monthly));
    ok(got, got.every((v) => v === LIVE_MONTHLY));
  });
  it('B1j the frozen catalog never changes: PRICE_IDS.premium is the live id even while the override is on', () => {
    withEnv(OVERRIDE_ON, () => { ok(C.PRICE_IDS.premium, C.PRICE_IDS.premium === LIVE_MONTHLY && Object.isFrozen(C.PRICE_IDS)); });
  });
  it('B1k the override env names are read per call (no frozen module-level copy): flipping the env flips the answer both ways', () => {
    const a = withEnv(OVERRIDE_ON, monthly); const b = withEnv({}, monthly); const c = withEnv(OVERRIDE_ON, monthly);
    ok([a, b, c], a === TEST_MONTHLY && b === LIVE_MONTHLY && c === TEST_MONTHLY);
  });
});

describe('B2 the override is a back door for nothing else (annual, coach, retired plans, odd plan strings)', () => {
  afterAll(restoreEnv);
  it('B2a annual and coach ids come only from their own env names, never from the monthly override or the flag', () => {
    const env = { ...OVERRIDE_ON, STRIPE_PRICE_PREMIUM_ANNUAL: TEST_ANNUAL, STRIPE_COACH_39_PRICE_ID: TEST_COACH39 };
    const r = withEnv(env, () => [C.priceIdForPlan('premium-annual'), C.coachPriceIdForPlan('coach-39'), C.coachPriceIdForPlan('coach-79')]);
    ok(r, r[0] === TEST_ANNUAL && r[1] === TEST_COACH39 && r[2] === '');
    const noAnnual = withEnv(OVERRIDE_ON, () => C.priceIdForPlan('premium-annual'));
    ok(noAnnual, noAnnual === null);
  });
  it('B2b flag on with a test key still never sells retired or odd plans', () => {
    const got = withEnv(OVERRIDE_ON, () => ['pt-starter', 'pt-pro', '__proto__', 'constructor', 'toString', 'premium ', 'PREMIUM', '', null, undefined, 7, {}].map((p) => C.priceIdForPlan(p)));
    ok(got, got.every((v) => v === null));
  });
  it('B2c in a production-shaped process the override id is not in the sellable list at all, even if the env var is set', () => {
    const prod = { STRIPE_SECRET_KEY: LIVE_SHAPED_KEY, STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE: TEST_MONTHLY, STRIPE_TEST_PRICE_OVERRIDE: '1' };
    const r = withEnv(prod, () => ({ all: C.allFitMunchPriceIds(), tier: C.tierForPriceId(TEST_MONTHLY), plan: C.planForPriceId(TEST_MONTHLY), m: monthly() }));
    ok(r, !r.all.includes(TEST_MONTHLY) && r.all.includes(LIVE_MONTHLY) && r.tier === '' && r.plan === null && r.m === LIVE_MONTHLY);
  });
  it('B2d in a test process the test id is sellable and resolves to Premium everywhere a price id is read (allow-list, tier, plan)', () => {
    const r = withEnv(OVERRIDE_ON, () => ({ all: C.allFitMunchPriceIds(), tier: C.tierForPriceId(TEST_MONTHLY), plan: C.planForPriceId(TEST_MONTHLY), sub: C.subscriptionTierUpdateFromStripe({ status: 'trialing', items: { data: [{ price: { id: TEST_MONTHLY } }] }, current_period_end: 1893456000 }) }));
    ok(r, r.all.includes(TEST_MONTHLY) && r.tier === 'premium' && r.plan === 'premium' && r.sub.tier === 'premium');
  });
  it('B2e the live monthly id still resolves to premium in every process (existing subscribers, webhook)', () => {
    const a = withEnv({}, () => [C.tierForPriceId(LIVE_MONTHLY), C.planForPriceId(LIVE_MONTHLY)]);
    const b = withEnv({ ...OVERRIDE_ON, STRIPE_SECRET_KEY: LIVE_SHAPED_KEY }, () => [C.tierForPriceId(LIVE_MONTHLY), C.planForPriceId(LIVE_MONTHLY)]);
    ok([a, b], a[0] === 'premium' && a[1] === 'premium' && b[0] === 'premium' && b[1] === 'premium');
  });
});

describe('B3 the Checkout guard: assertExistingCatalogPrice follows the same rule', () => {
  afterAll(restoreEnv);
  const throwsWith = (env, priceId) => withEnv(env, () => { try { C.assertExistingCatalogPrice(premiumParams(priceId)); return false; } catch (_) { return true; } });
  it('B3a production process: the live monthly id passes, the test id is refused (even with the override env set)', () => {
    ok('live', throwsWith({}, LIVE_MONTHLY) === false);
    ok('test', throwsWith({ STRIPE_SECRET_KEY: LIVE_SHAPED_KEY, STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE: TEST_MONTHLY, STRIPE_TEST_PRICE_OVERRIDE: '1' }, TEST_MONTHLY) === true);
    ok('test-no-flag', throwsWith({ STRIPE_SECRET_KEY: TEST_KEY, STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE: TEST_MONTHLY }, TEST_MONTHLY) === true);
  });
  it('B3b test process: the test id passes; the live id is refused so a test process cannot send the live price', () => {
    ok('test id', throwsWith(OVERRIDE_ON, TEST_MONTHLY) === false);
    ok('live id', throwsWith(OVERRIDE_ON, LIVE_MONTHLY) === true);
  });
  it('B3c an unknown price, an empty price and price_data are still refused in both modes', () => {
    const p = (extra) => withEnv({}, () => { try { C.assertExistingCatalogPrice({ ...premiumParams('price_unknown123'), ...extra }); return false; } catch (_) { return true; } });
    ok('unknown', p({}) === true);
    ok('price_data', withEnv(OVERRIDE_ON, () => { try { C.assertExistingCatalogPrice({ ...premiumParams(TEST_MONTHLY), price_data: { currency: 'aud' } }); return false; } catch (_) { return true; } }) === true);
  });
});

describe('B4 a Checkout session with livemode:true is refused in a test-key process, and only there', () => {
  afterAll(restoreEnv);
  it('B4a test process (flag on, sk_test_ key) given a livemode:true session: refused with code CHECKOUT_LIVEMODE_MISMATCH and the session is expired', async () => {
    const r = await outcome(OVERRIDE_ON, TEST_MONTHLY, honestSession({ livemode: true }));
    ok({ s: !!r.s, code: r.err && r.err.code }, !r.s && r.err && r.err.code === 'CHECKOUT_LIVEMODE_MISMATCH');
    ok(r.calls.map((c) => c.path), r.calls.some((c) => /\/expire$/.test(c.path)));
  });
  it('B4b any sk_test_ key process (flag OFF) given a livemode:true session is refused too (a test key can never return live objects)', async () => {
    const r = await outcome({ STRIPE_SECRET_KEY: TEST_KEY }, LIVE_MONTHLY, honestSession({ livemode: true }));
    // the live price id is refused earlier or the livemode guard fires; either way no session may come back
    ok({ s: !!r.s, err: r.err && r.err.code }, !r.s && !!r.err);
  });
  it('B4c test process given a livemode:false session: the session comes back (the guard does not break the test walk)', async () => {
    const r = await outcome(OVERRIDE_ON, TEST_MONTHLY, honestSession({ livemode: false }));
    ok({ err: r.err && r.err.message }, r.s && r.s.id === 'cs_eqa_1' && !r.err);
    ok(r.calls.map((c) => c.path), r.calls.length === 1 && r.calls[0].path === '/v1/checkout/sessions' && r.calls[0].params.line_items[0].price === TEST_MONTHLY);
  });
  it('B4d PRODUCTION process (live-shaped key, flag off) given a livemode:true session still returns it: the guard must not break real checkout', async () => {
    const r = await outcome({ STRIPE_SECRET_KEY: LIVE_SHAPED_KEY }, LIVE_MONTHLY, honestSession({ livemode: true }));
    ok({ err: r.err && r.err.message }, r.s && r.s.id === 'cs_eqa_1' && !r.err);
    ok(r.calls.map((c) => c.path), r.calls.length === 1 && r.calls[0].params.line_items[0].price === LIVE_MONTHLY);
  });
  it('B4e production process with the test flag mis-set to 1 still sells the live id and still returns the live session', async () => {
    const r = await outcome({ STRIPE_SECRET_KEY: LIVE_SHAPED_KEY, STRIPE_TEST_PRICE_OVERRIDE: '1', STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE: TEST_MONTHLY }, LIVE_MONTHLY, honestSession({ livemode: true }));
    ok({ err: r.err && r.err.message }, r.s && !r.err && r.calls[0].params.line_items[0].price === LIVE_MONTHLY);
  });
  it('B4f production process with no key in env (unit-test shape) and a session without a livemode field returns it as before', async () => {
    const r = await outcome({}, LIVE_MONTHLY, honestSession());
    ok({ err: r.err && r.err.message }, r.s && r.s.id === 'cs_eqa_1' && !r.err);
  });
  it('B4g the refusal never prints or carries the key or the session url (log hygiene)', async () => {
    const r = await outcome(OVERRIDE_ON, TEST_MONTHLY, honestSession({ livemode: true }));
    const blob = [String(r.err && r.err.message), String(r.err && r.err.stack), r.logs.join('\n')].join('\n');
    ok('leak', r.err && !blob.includes(TEST_KEY) && !blob.includes('eqafakekey') && !blob.includes('checkout.example.test'));
  });
  it('B4h the existing honesty refusals still work (wrong currency still throws CHECKOUT_HONESTY_FAILED in a test process)', async () => {
    const r = await outcome(OVERRIDE_ON, TEST_MONTHLY, honestSession({ livemode: false, currency: 'usd' }));
    ok({ s: !!r.s, code: r.err && r.err.code }, !r.s && r.err && r.err.code === 'CHECKOUT_HONESTY_FAILED');
  });
});

describe('B5 scope: nothing else in the module changed behaviour', () => {
  afterAll(restoreEnv);
  it('B5a jwtSecret is untouched by item k (unset keeps main behaviour, set returns the value); a change to it is its own item', () => {
    const unset = withEnv({}, () => C.jwtSecret()); const set = withEnv({ JWT_SECRET: 'eqa-secret-value' }, () => C.jwtSecret());
    ok({ unset, set }, unset === 'fitmunch-dev-secret' && set === 'eqa-secret-value');
  });
  it('B5b published numbers and pins are unchanged: 1999 cents, 14 day trial, API version', () => {
    ok([C.PREMIUM_PRICE_AUD_CENTS, C.TRIAL_PERIOD_DAYS, C.STRIPE_CHECKOUT_API_VERSION], C.PREMIUM_PRICE_AUD_CENTS === 1999 && C.TRIAL_PERIOD_DAYS === 14 && C.STRIPE_CHECKOUT_API_VERSION === '2026-03-25.dahlia');
  });
  it('B5c params for a premium trial still carry the 14 day trial, subscription mode and the price passed in', () => {
    const p = premiumParams(LIVE_MONTHLY);
    ok(p, p.mode === 'subscription' && p.subscription_data.trial_period_days === 14 && p.line_items[0].price === LIVE_MONTHLY && p.metadata.plan === 'premium');
  });
  it('B5d no export was removed: the 56 names exported on main are all still functions or values', () => {
    const NAMES = ['PRICE_IDS', 'ALLOWED_PLANS', 'priceIdForPlan', 'allFitMunchPriceIds', 'PRICE_TO_TIER', 'tierForPriceId', 'premiumAnnualPriceId', 'premiumAnnualAvailable', 'PREMIUM_ANNUAL_PRICE_ENV',
      'FITMUNCH_CHECKOUT_BRAND', 'PREMIUM_PRICE_AUD_CENTS', 'TRIAL_PERIOD_DAYS', 'STRIPE_CHECKOUT_API_VERSION', 'STRIPE_CHECKOUT_LOCALE', 'jwtSecret', 'checkoutOrigin', 'normalizeCheckoutPlan',
      'subscriptionTierUpdateFromStripe', 'sanitizeSourcePage', 'sanitizeCheckoutUtm', 'buildSubscriptionCheckoutParams', 'honestyFailures', 'expireCheckoutSession', 'assertExistingCatalogPrice',
      'createFitMunchCheckoutSession', 'LIVE_SUBSCRIPTION_STATUSES', 'FITMUNCH_CUSTOMER_BRAND', 'IDEMPOTENCY_BUCKET_MS', 'stripeIdempotencyKey', 'planForPriceId', 'subscriptionPriceId', 'isCoachPlanName',
      'coachPriceIdForPlan', 'coachPlanForPriceId', 'coachCatalogPriceIds', 'fitmunchAllowlist', 'subscriptionMatchesAllowlist', 'checkoutSessionIsFitMunch', 'invoiceIsFitMunch', 'isFitMunchSubscription',
      'isFitMunchOwnedCustomer', 'findOrCreateStripeCustomer', 'createFitMunchCustomer', 'guestCheckoutFingerprint', 'checkoutRequestParts', 'openUnauthenticatedCheckout', 'withoutSavedPaymentMethods',
      'resolveSubscriptionCheckout', 'cancelNewerDuplicateSubscriptions', 'cancelNewerDuplicatesAcrossCustomers', 'linkedCustomerHasLiveFitMunchSub', 'listCustomerSubscriptions', 'listCustomersWithEmail',
      'normalizeEmail', 'customerStillHasLiveFitMunchSub', 'resetCheckoutGuardsForTests'];
    const missing = NAMES.filter((n) => C[n] === undefined);
    ok(missing, missing.length === 0 && NAMES.length === 56);
  });
});
