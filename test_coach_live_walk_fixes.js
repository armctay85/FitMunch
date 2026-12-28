/**
 * Coach live-walk fixes:
 *  1. Coach plans register as client until Stripe confirms; confirmation promotes to pt.
 *  2. Login with ?invite= links an existing, password-verified account.
 *  3. Diet filter save UI (status text, disabled button, stale-read guard).
 * Postgres and Stripe are mocked.
 */
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

process.env.STRIPE_COACH_39_PRICE_ID = 'price_coach39_test';
process.env.STRIPE_COACH_79_PRICE_ID = 'price_coach79_test';

const app = require('./server.js');
const storage = require('./server/storage.js');
const { jwtSecret } = require('./lib/fitmunch-checkout');

const UUID_PT = '11111111-1111-4111-8111-111111111111';
const UUID_CLIENT = '22222222-2222-4222-8222-222222222222';
const UUID_OTHER_PT = '33333333-3333-4333-8333-333333333333';
const FUTURE = new Date(Date.now() + 86400000).toISOString();
const PAST = new Date(Date.now() - 86400000).toISOString();

let spy;
let state;

// Tiny in-memory stand-in for the SQL this suite touches.
function installPool(overrides = {}) {
  state = {
    roles: { [UUID_PT]: 'pt', [UUID_CLIENT]: 'client' },
    settings: { [UUID_PT]: { coach: { tier: 'active', plan: 'coach-39' } } },
    invites: {},
    links: [],
    roleUpdates: [],
    ...overrides,
  };
  spy = jest.spyOn(Pool.prototype, 'query').mockImplementation(async (arg, params = []) => {
    const sql = String(arg && arg.text ? arg.text : arg);
    if (/SELECT role, pt_id FROM users/i.test(sql)) return { rows: [{ role: state.roles[params[0]] }] };
    if (/SELECT role FROM users/i.test(sql)) return { rows: state.roles[params[0]] ? [{ role: state.roles[params[0]] }] : [] };
    if (/SELECT settings, role FROM users/i.test(sql)) return { rows: [{ settings: state.settings[params[0]] || {}, role: state.roles[params[0]] }] };
    if (/SELECT settings FROM users/i.test(sql)) return { rows: [{ settings: state.settings[params[0]] || {} }] };
    if (/FROM client_invitations/i.test(sql)) return { rows: state.invites[params[0]] ? [state.invites[params[0]]] : [] };
    if (/SELECT pt_id FROM pt_clients/i.test(sql)) return { rows: state.links.filter((l) => l.client_id === params[0]).map((l) => ({ pt_id: l.pt_id })) };
    if (/COUNT\(\*\)/i.test(sql)) return { rows: [{ n: 0 }] };
    if (/INSERT INTO pt_clients/i.test(sql)) { state.links.push({ pt_id: params[0], client_id: params[1] }); return { rows: [], rowCount: 1 }; }
    if (/UPDATE client_invitations SET accepted=TRUE/i.test(sql)) { state.invites[params[0]].accepted = true; return { rows: [], rowCount: 1 }; }
    if (/UPDATE users SET role = 'pt'/i.test(sql)) {
      const cur = state.roles[params[0]];
      const changed = cur === undefined || cur === null || cur === 'client';
      if (changed) { state.roles[params[0]] = 'pt'; state.roleUpdates.push(params[0]); }
      return { rows: [], rowCount: changed ? 1 : 0 };
    }
    return { rows: [], rowCount: 0 };
  });
}

afterEach(() => {
  if (spy) spy.mockRestore();
  spy = null;
  jest.restoreAllMocks();
});

describe('Defect 1: Coach roles follow Stripe confirmation', () => {
  function stubRegister() {
    const created = [];
    jest.spyOn(storage, 'getUserByEmail').mockResolvedValue(undefined);
    jest.spyOn(storage, 'createUser').mockImplementation(async (email, name, hash, extras) => {
      created.push(extras);
      return { id: UUID_CLIENT, email, name, role: extras.role };
    });
    return created;
  }

  test.each(['coach-39', 'coach-79'])('registering with plan %s creates role client, not pt', async (plan) => {
    installPool();
    const created = stubRegister();
    await request(app)
      .post('/api/auth/register')
      .send({ name: 'New Coach', email: `${plan}@example.com`, password: 'password123', plan });
    expect(created).toHaveLength(1);
    expect(created[0].role).toBe('client');
  });

  test.each([
    ['role pt', { role: 'pt' }],
    ['accountType pt', { accountType: 'pt' }],
    ['plan starter', { plan: 'starter' }],
    ['plan pro', { plan: 'pro' }],
    ['plan coach-39', { plan: 'coach-39' }],
    ['plan coach-79', { plan: 'coach-79' }],
  ])('public register with %s creates role client, never pt', async (label, extra) => {
    installPool();
    const created = stubRegister();
    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Self Serve', email: 'self-serve@example.com', password: 'password123', ...extra });
    expect(res.status).toBe(201);
    expect(created).toHaveLength(1);
    expect(created[0].role).toBe('client');
    expect(created[0].role).not.toBe('pt');
  });

  test('an unpaid coach registrant gets 403 from /api/coach/clients even with a pt claim in the token', async () => {
    installPool();
    const token = jwt.sign({ userId: UUID_CLIENT, role: 'pt' }, jwtSecret());
    const res = await request(app).get('/api/coach/clients').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
    const t2 = jwt.sign({ userId: UUID_CLIENT, role: 'client' }, jwtSecret());
    const res2 = await request(app).get('/api/coach/clients').set('Authorization', `Bearer ${t2}`);
    expect(res2.status).toBe(403);
  });

  test('a client token can start /api/coach/checkout', async () => {
    installPool();
    const stripe = {
      prices: { retrieve: jest.fn(async (id) => ({ id, active: true, currency: 'aud', recurring: { interval: 'month', interval_count: 1 }, unit_amount: 3900 })) },
      customers: {
        create: jest.fn(async (p) => ({ id: 'cus_1', email: p.email, metadata: p.metadata })),
        retrieve: jest.fn(async (id) => ({ id, email: 'c@example.com', metadata: { brand: 'fitmunch', product: 'fitmunch', userId: 'pt-1' } })),
        list: jest.fn(async () => ({ data: [] })),
        search: jest.fn(async () => ({ data: [] })),
      },
      subscriptions: { list: jest.fn(async () => ({ data: [] })), update: jest.fn() },
      checkout: { sessions: { list: jest.fn(async () => ({ data: [] })) } },
      rawRequest: jest.fn(async () => ({
        id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1', currency: 'aud', locale: 'en-GB',
        adaptive_pricing: { enabled: false }, branding_settings: { display_name: 'FitMunch' },
      })),
    };
    require('./lib/fitmunch-coach-billing').resetCoachPriceCheckForTests();
    app._private.setStripeForTests(stripe);
    const originalGetUserById = storage.getUserById;
    storage.getUserById = jest.fn(async (id) => ({
      id, email: 'c@example.com', name: 'New Coach', role: 'client', subscriptionTier: 'free', stripeCustomerId: null, settings: {},
    }));
    const token = jwt.sign({ userId: 'pt-1', email: 'c@example.com', role: 'client' }, jwtSecret());
    const res = await request(app).post('/api/coach/checkout').set('Authorization', `Bearer ${token}`).send({ plan: 'coach-39' });
    expect(res.status).toBe(200);
    expect(res.body.url).toContain('checkout.stripe.com');
  });

  test.each(['trial', 'active'])('updateUserCoachBilling tier %s promotes a client to pt', async (tier) => {
    installPool();
    const saved = await storage.updateUserCoachBilling(UUID_CLIENT, { tier, plan: 'coach-39' }, {});
    expect(saved.tier).toBe(tier);
    expect(state.roles[UUID_CLIENT]).toBe('pt');
    const promote = spy.mock.calls.map((c) => String(c[0])).find((s) => /SET role = 'pt'/.test(s));
    expect(promote).toMatch(/updated_at = NOW\(\)/);
  });

  test('updateUserCoachBilling tier cancelled does not promote', async () => {
    installPool();
    await storage.updateUserCoachBilling(UUID_CLIENT, { tier: 'cancelled', plan: 'coach-39' }, {});
    await storage.updateUserCoachBilling(UUID_CLIENT, null, {});
    expect(state.roles[UUID_CLIENT]).toBe('client');
    expect(state.roleUpdates).toEqual([]);
  });

  test('an existing pt keeps role pt and the promotion SQL only targets client or unset roles', async () => {
    installPool({ roles: { [UUID_PT]: 'pt', admin1: 'admin' } });
    await storage.updateUserCoachBilling(UUID_PT, { tier: 'active', plan: 'coach-79' }, {});
    await storage.updateUserCoachBilling('admin1', { tier: 'active', plan: 'coach-79' }, {});
    expect(state.roles[UUID_PT]).toBe('pt');
    expect(state.roles.admin1).toBe('admin');
    const promote = spy.mock.calls.map((c) => String(c[0])).find((s) => /SET role = 'pt'/.test(s));
    expect(promote).toMatch(/role IS NULL OR role = 'client'/);
  });

  test('every Coach confirmation path goes through updateUserCoachBilling', () => {
    const files = ['lib/stripe-webhook.js', 'lib/fitmunch-account-link.js', 'server.js', 'api_server.js'];
    const srcs = files.map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8'));
    for (const src of srcs.slice(0, 3)) expect(src).toMatch(/updateUserCoachBilling\(/);
    expect(srcs.join('\n')).not.toMatch(/settings\.coach\s*=/);
  });
});

describe('Defect 2: login with an invite token links an existing account', () => {
  const TOKEN = 'invite-token-1';
  let hash;
  beforeAll(async () => { hash = await bcrypt.hash('correct-password', 4); });

  function stubUser() {
    jest.spyOn(storage, 'getUserByEmail').mockResolvedValue({
      id: UUID_CLIENT, email: 'c@example.com', name: 'Cee', passwordHash: hash, subscriptionTier: 'free',
    });
  }
  function login(body) {
    stubUser();
    return request(app).post('/api/auth/login').send({ email: 'c@example.com', password: 'correct-password', ...body });
  }
  const invite = (over = {}) => ({ token: TOKEN, pt_id: UUID_PT, accepted: false, expires_at: FUTURE, ...over });

  test('a valid invite links the account to the coach and marks the invite accepted', async () => {
    installPool({ invites: { [TOKEN]: invite() } });
    const res = await login({ inviteToken: TOKEN });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.invite).toEqual({ linked: true });
    expect(state.links).toEqual([{ pt_id: UUID_PT, client_id: UUID_CLIENT }]);
    expect(state.invites[TOKEN].accepted).toBe(true);
  });

  test('login without an invite has no invite field', async () => {
    installPool();
    const res = await login({});
    expect(res.status).toBe(200);
    expect(res.body.invite).toBeUndefined();
  });

  test.each([
    ['unknown token', {}, 'nope', /not valid/i],
    ['expired invite', { [TOKEN]: invite({ expires_at: PAST }) }, TOKEN, /expired/i],
    ['already used invite', { [TOKEN]: invite({ accepted: true }) }, TOKEN, /already been used/i],
  ])('%s returns linked false with a clear message and still signs in', async (_n, invites, tok, msg) => {
    installPool({ invites });
    const res = await login({ inviteToken: tok });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.invite.linked).toBe(false);
    expect(res.body.invite.error).toMatch(msg);
    expect(state.links).toEqual([]);
  });

  test('an account already linked to a different coach is not re-linked', async () => {
    installPool({
      invites: { [TOKEN]: invite() },
      links: [{ pt_id: UUID_OTHER_PT, client_id: UUID_CLIENT }],
    });
    const res = await login({ inviteToken: TOKEN });
    expect(res.body.invite.linked).toBe(false);
    expect(res.body.invite.error).toMatch(/different coach/i);
    expect(state.links).toHaveLength(1);
    expect(state.invites[TOKEN].accepted).toBe(false);
  });

  test('a wrong password never links', async () => {
    installPool({ invites: { [TOKEN]: invite() } });
    stubUser();
    const res = await request(app).post('/api/auth/login').send({ email: 'c@example.com', password: 'wrong-password', inviteToken: TOKEN });
    expect(res.status).toBe(401);
    expect(res.body.invite).toBeUndefined();
    expect(state.links).toEqual([]);
    expect(state.invites[TOKEN].accepted).toBe(false);
  });

  test('a trainer account is not linked as a client', async () => {
    installPool({ invites: { [TOKEN]: invite() }, roles: { [UUID_CLIENT]: 'pt', [UUID_PT]: 'pt' } });
    const res = await login({ inviteToken: TOKEN });
    expect(res.body.invite.linked).toBe(false);
    expect(state.links).toEqual([]);
  });

  test('login.html sends the invite token and shows the error with a Continue button', () => {
    const html = fs.readFileSync(path.join(__dirname, 'public/login.html'), 'utf8');
    expect(html).toMatch(/inviteToken/);
    expect(html).toMatch(/data\.invite\.linked === false/);
    expect(html).toMatch(/cont\.textContent = 'Continue'/);
  });
});

describe('Defect 3: diet filter save UI', () => {
  const html = fs.readFileSync(path.join(__dirname, 'public/app.html'), 'utf8');

  test('has a polite status element for the filters', () => {
    expect(html).toMatch(/id="mp-filters-status"[^>]*role="status"[^>]*aria-live="polite"/);
  });

  test('the Save filters button is disabled while saving and restored after', () => {
    expect(html).toMatch(/btn\.disabled = !!on/);
    expect(html).toMatch(/on \? 'Saving\.\.\.' : 'Save filters'/);
    expect(html).toMatch(/setFiltersSaving\(true, ''\)/);
    expect(html).toMatch(/finally \{[\s\S]*setFiltersSaving\(false,/);
  });

  test('uses the Filters saved. confirmation and a not-saved message only on failure', () => {
    expect(html).toContain("'Filters saved.'");
    expect(html).toMatch(/result && result\.ok \? 'Filters saved\.' : 'Filters not saved\.'/);
  });

  test('saves are serialised and a stale profile read is ignored via filtersEpoch', () => {
    expect(html).toMatch(/while \(dietSaveBusy\)/);
    expect(html).toMatch(/if \((filtersEpoch|readFiltersEpoch\(\)) === filtersEpochAtStart\)/);
    // loadPortalHome reads the epoch safely so the portal home test sandbox (no filtersEpoch) does not throw.
    expect(html).toMatch(/typeof filtersEpoch === 'number' \? filtersEpoch : 0/);
    for (const fn of ['toggleDietTag', 'addTypedAllergy']) {
      const body = html.slice(html.indexOf(`function ${fn}(`)).split(/\n\}\n/)[0];
      expect(body).toMatch(/filtersEpoch\+\+/);
    }
  });

  test('saveDietFilters logic: serialises, reports status, quiet save clears it', async () => {
    const src = (name) => {
      let start = html.indexOf(`async function ${name}(`);
      if (start < 0) start = html.indexOf(`function ${name}(`);
      const end = html.indexOf('\n}\n', start) + 2;
      return html.slice(start, end);
    };
    const els = {
      'mp-save-filters': { disabled: false, textContent: 'Save filters' },
      'mp-filters-status': { textContent: '' },
    };
    const make = new Function('document', 'result', `
      let dietSaveBusy = null;
      ${src('setFiltersSaving')}
      ${src('saveDietFilters')}
      async function saveDietFiltersNow() { await new Promise(r => setTimeout(r, 5)); return result; }
      return saveDietFilters;
    `);
    const doc = { getElementById: (id) => els[id] };

    const save = make(doc, { ok: true, skipped: true });
    const p1 = save();
    expect(els['mp-save-filters'].disabled).toBe(true);
    expect(await save()).toEqual({ ok: false, busy: true });
    expect(els['mp-save-filters'].disabled).toBe(true);
    await p1;
    expect(els['mp-save-filters'].disabled).toBe(false);
    expect(els['mp-save-filters'].textContent).toBe('Save filters');
    expect(els['mp-filters-status'].textContent).toBe('Filters saved.');

    const failing = make(doc, { ok: false });
    await failing();
    expect(els['mp-filters-status'].textContent).toBe('Filters not saved.');
    await failing({ quiet: true });
    expect(els['mp-filters-status'].textContent).toBe('');
  });

  test('no em or en dashes in the new user-facing strings', () => {
    const api = fs.readFileSync(path.join(__dirname, 'api_server.js'), 'utf8');
    const block = api.slice(api.indexOf('async function linkExistingUserToInvite'), api.indexOf('// POST /api/auth/login'));
    const strings = block.match(/fail\('[^']*'\)/g) || [];
    expect(strings.length).toBeGreaterThan(4);
    strings.forEach((s) => expect(s).not.toMatch(/[–—]/));
    for (const s of ['Filters saved.', 'Filters not saved.', 'Saving...']) expect(html).toContain(s);
  });
});

// fm-ff-1229: coach page shell fonts, radius, link colour, sample image
describe('coach page shell (fm-ff-1229)', () => {
  const coachHtml = fs.readFileSync(path.join(__dirname, 'public', 'coach.html'), 'utf8');
  const coachCss = fs.readFileSync(path.join(__dirname, 'public', 'css', 'fm-coach.css'), 'utf8');

  test('S-1 links the font stylesheet and preloads Bricolage', () => {
    expect(coachHtml).toMatch(/<link rel="stylesheet" href="\/css\/fm-fonts\.css\?v=[0-9a-f]+"\/>/);
    expect(coachHtml).toMatch(/rel="preload" href="\/fonts\/bricolage-grotesque-800\.woff2"/);
    expect(fs.existsSync(path.join(__dirname, 'public', 'fonts', 'bricolage-grotesque-800.woff2'))).toBe(true);
  });

  test('S-2 no Georgia in fm-coach.css, shell fonts and pill radius on buttons', () => {
    expect(coachCss).not.toMatch(/Georgia/i);
    expect(coachCss.match(/\nbody \{[^}]*\}/)[0]).toMatch(/--fm-font-body/);
    expect(coachCss.match(/\nbutton, \.btn \{[^}]*\}/)[0]).toMatch(/border-radius: 999px/);
    expect(coachCss).toMatch(/h1, h2, h3, button, \.btn[^{]*\{\s*font-family: var\(--fm-font-display/);
  });

  test('S-3 compare link uses the shell link colour', () => {
    expect(coachHtml).toMatch(/\.pitch a:not\(\.btn\)\{color:var\(--leaf2\)/);
    expect(coachHtml).toContain('href="#coach-tiers">Compare the 14-day trial plans</a>');
  });

  test('S-4 pricing desktop hero image is shown uncropped', () => {
    const pricingHtml = fs.readFileSync(path.join(__dirname, 'public', 'pricing.html'), 'utf8');
    const desk = pricingHtml.match(/@media\(min-width:861px\)\{[\s\S]*?\n\}/)[0];
    expect(desk).toMatch(/\.pr-hero \.hero-app\{max-height:none;object-fit:contain\}/);
    expect(desk).not.toMatch(/\.hero-app\{[^}]*max-height:300px/);
    expect(pricingHtml).toMatch(/@media\(min-width:861px\) and \(max-height:760px\)\{\s*\.pr-hero \.hero-app\{max-height:none\}/);
  });
});
