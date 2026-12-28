/** FitMunch train FM-T6: fixes to promises already live (FM-114 receipts feed the pantry, FM-112 export, Coach loading). */
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://test:test@localhost:5432/test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';

const USER_ID = '3f1c2b9a-7d4e-4a55-9b1e-0c6f2d8a4e71';

const db = { pantry: [], failPantry: false };

function fakeQuery(sql, params) {
  if (/^\s*INSERT INTO user_pantry/.test(sql)) {
    if (db.failPantry) return Promise.reject(Object.assign(new Error('db down'), { code: 'ECONNRESET' }));
    if (/unnest/.test(sql)) {
      db.pantryQueries = (db.pantryQueries || 0) + 1;
      const [uid, keys, names] = params;
      keys.forEach((k, i) => {
        let r = db.pantry.find((x) => x.user_id === uid && x.item_key === k);
        if (!r) { r = { user_id: uid, item_key: k }; db.pantry.push(r); }
        Object.assign(r, { item_name: names[i], in_pantry: true, source: 'receipt', updated_at: new Date('2026-12-28T00:00:00Z') });
      });
      return Promise.resolve({ rows: keys.map((k) => ({ item_key: k })) });
    }
    const [user_id, item_key, item_name, in_pantry, source] = params;
    let row = db.pantry.find((r) => r.user_id === user_id && r.item_key === item_key);
    if (!row) { row = { user_id, item_key }; db.pantry.push(row); }
    Object.assign(row, { item_name, in_pantry, source, updated_at: new Date('2026-12-28T00:00:00Z') });
    return Promise.resolve({ rows: [row] });
  }
  if (/FROM user_pantry/.test(sql)) {
    return Promise.resolve({ rows: db.pantry.filter((r) => r.user_id === params[0]) });
  }
  return Promise.resolve({ rows: [] });
}

jest.mock('pg', () => ({
  Pool: class {
    query(sql, params) { return fakeQuery(sql, params); }
    on() { return this; }
    end() { return Promise.resolve(); }
  },
}));

let profile = null;
let userSettings = { aiDataConsent: true };
jest.mock('./server/storage.js', () => {
  const actual = jest.requireActual('./server/storage.js');
  return {
    ...actual,
    getUserById: jest.fn(async (id) => ({ id, name: 'Me', email: 'me@example.com', subscriptionTier: 'free', createdAt: '2026-10-01', settings: userSettings })),
    getProfile: jest.fn(async () => profile),
  };
});

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { JSDOM } = require('jsdom');
const app = require('./server.js');
const receiptRouter = require('./receipt-scanner');
const aiUsage = require('./lib/ai-usage');
const pm = require('./lib/price-memory');

const token = jwt.sign({ userId: USER_ID, name: 'Me' }, process.env.JWT_SECRET);
const auth = { Authorization: `Bearer ${token}` };
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

let haul;
function scan() {
  return request(app).post('/api/receipt/scan').set(auth)
    .attach('receipt', TINY_PNG, { filename: 'receipt.png', contentType: 'image/png' });
}

const counters = require('./lib/shared-counters');
afterAll(() => counters.resetSharedCountersForTests());

beforeEach(() => {
  counters.resetSharedCountersForTests();
  const hits = new Map();
  counters.setSharedCounterQueryForTests(async (sql, params) => {
    if (!/INSERT INTO rate_limit_counters/.test(sql)) return { rows: [] };
    const k = params.slice(0, 3).join('|');
    hits.set(k, (hits.get(k) || 0) + 1);
    return { rows: [{ hits: hits.get(k) }] };
  });
  db.pantry.length = 0;
  db.failPantry = false;
  profile = null;
  userSettings = { aiDataConsent: true };
  haul = [
    { name: 'Chicken breast 1kg', quantity: 1, unit: 'kg', price: 12.5, category: 'meat' },
    { name: 'Brown rice', quantity: 1, unit: 'each', price: 3, category: 'grains' },
    { name: 'Broccoli', quantity: 1, unit: 'each', category: 'vegetables' },
  ];
  jest.spyOn(aiUsage, 'checkAndConsume').mockResolvedValue({ allowed: true });
  receiptRouter._setVisionForTests(async () => ({ ok: true, text: JSON.stringify(haul) }));
});
afterEach(() => {
  receiptRouter._setVisionForTests(null);
  jest.restoreAllMocks();
});

describe('FM-114 receipts feed your pantry', () => {
  it('a scan fills the pantry with in_pantry true and source receipt', async () => {
    const res = await scan().expect(200);
    expect(res.body.success).toBe(true);
    expect(db.pantry.length).toBe(3);
    for (const r of db.pantry) {
      expect(r.user_id).toBe(USER_ID);
      expect(r.in_pantry).toBe(true);
      expect(r.source).toBe('receipt');
    }
    expect(db.pantry.map((r) => r.item_name.toLowerCase()).join('|')).toMatch(/chicken/);
    expect(db.pantry.map((r) => r.item_name.toLowerCase()).join('|')).toMatch(/broccoli/);
  });

  it('an item with an allergy hit is skipped and the rest are kept', async () => {
    haul.push({ name: 'Peanut butter', quantity: 1, unit: 'each', price: 4, category: 'pantry' });
    profile = { allergies: ['peanut'], dietaryPreferences: [] };
    const res = await scan().expect(200);
    const flagged = res.body.items.find((i) => /peanut/i.test(i.name));
    expect(flagged && flagged.contains && flagged.contains.length).toBeGreaterThan(0);
    expect(db.pantry.some((r) => /peanut/i.test(r.item_name))).toBe(false);
    expect(db.pantry.length).toBe(3);
  });

  it('addReceiptItemsToPantry skips contains and unchecked, de-duplicates and caps the count', async () => {
    const pool = { query: (sql, params) => fakeQuery(sql, params) };
    const items = [
      { name: 'Oats' },
      { name: 'oats' },
      { name: 'Almond milk', contains: ['tree-nut'] },
      { name: 'Mystery tin', unchecked: true },
    ];
    for (let i = 0; i < 100; i += 1) items.push({ name: `Fresh item ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}x` });
    const out = await pm.addReceiptItemsToPantry(pool, { userId: USER_ID, items });
    expect(out.added).toBeLessThanOrEqual(pm.MAX_PANTRY_PER_SCAN);
    expect(db.pantry.length).toBe(out.added);
    const names = db.pantry.map((r) => r.item_name.toLowerCase());
    expect(names.filter((n) => n === 'oats')).toHaveLength(1);
    expect(names.some((n) => /almond|mystery/.test(n))).toBe(false);
    const none = await pm.addReceiptItemsToPantry(pool, { userId: 'not-a-uuid', items });
    expect(none.added).toBe(0);
  });

  it.each([14, 40])('writes a %i-item receipt in one batched query, well under the wait cap', async (n) => {
    db.pantryQueries = 0;
    let calls = 0;
    const pool = { query: (sql, params) => { calls += 1; return fakeQuery(sql, params); } };
    const items = [];
    for (let i = 0; i < n; i += 1) items.push({ name: `Receipt thing ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}x` });
    const t0 = Date.now();
    const out = await pm.addReceiptItemsToPantry(pool, { userId: USER_ID, items });
    expect(Date.now() - t0).toBeLessThan(pm.PRICE_MEMORY_WAIT_MS);
    expect(calls).toBe(1);
    expect(db.pantryQueries).toBe(1);
    expect(out.added).toBe(n);
    expect(db.pantry).toHaveLength(n);
  });

  it('a pantry database failure never breaks the scan response', async () => {
    db.failPantry = true;
    await scan().expect(200);
  });

  it('POST /api/receipt/first-scan writes no pantry rows', async () => {
    const res = await request(app).post('/api/receipt/first-scan').field('aiConsent', 'true')
      .attach('receipt', TINY_PNG, { filename: 'receipt.png', contentType: 'image/png' })
      .expect(200);
    expect(res.body.success).toBe(true);
    expect(db.pantry).toHaveLength(0);
  });

  it('a pantry write failure leaves the scan 200 with the same items', async () => {
    const ok = await scan().expect(200);
    db.pantry.length = 0;
    db.failPantry = true;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await scan().expect(200);
    expect(res.body.success).toBe(true);
    expect(res.body.items.length).toBe(ok.body.items.length);
    expect(db.pantry).toHaveLength(0);
    expect(warn).toHaveBeenCalled();
  });
});

describe('FM-112 export carries the email consent booleans', () => {
  function exported() {
    return request(app).get('/api/auth/export').set(auth);
  }

  it('reads emailConsent and unsubscribed from settings', async () => {
    userSettings = { aiDataConsent: true, emailConsent: true, unsubscribed: true };
    const res = await exported().expect(200);
    const body = JSON.parse(res.text);
    expect(body.account.emailConsent).toBe(true);
    expect(body.account.emailUnsubscribed).toBe(true);
  });

  it('is false when unset or not exactly true, and handles settings stored as a JSON string', async () => {
    userSettings = { emailConsent: 'yes', unsubscribed: 1 };
    let body = JSON.parse((await exported().expect(200)).text);
    expect(body.account.emailConsent).toBe(false);
    expect(body.account.emailUnsubscribed).toBe(false);
    userSettings = JSON.stringify({ emailConsent: true });
    body = JSON.parse((await exported().expect(200)).text);
    expect(body.account.emailConsent).toBe(true);
    expect(body.account.emailUnsubscribed).toBe(false);
  });
});

describe('Coach loading state', () => {
  const src = fs.readFileSync(path.join(__dirname, 'public/js/fm-coach.js'), 'utf8');
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
  const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0)); };

  function boot(fetchImpl) {
    const dom = new JSDOM([
      '<p id="coach-error" hidden></p><section id="coach-pitch"></section><div id="coach-workspace"></div>',
    ].join(''), { runScripts: 'outside-only', url: 'http://localhost/coach' });
    const { window } = dom;
    window.localStorage.setItem('fm_token', 'coach-test-token');
    window.fetch = fetchImpl;
    window.eval(src);
    return window;
  }

  it('shows a status node in #coach-workspace while requests are pending and removes it when the form shows', async () => {
    const clients = deferred();
    const window = boot(async (url) => {
      const u = String(url);
      if (u === '/api/coach/clients') { await clients.promise; return ok({ success: true, clients: [] }); }
      if (u === '/api/coach/branding') return ok({ success: true, branding: { practiceName: '', accent: '#1f9d4a', logoDataUrl: null } });
      if (u === '/api/coach/gate') return ok({ success: true, gate: { installed: false } });
      return ok({});
    });
    const doc = window.document;
    await settle();
    const loading = doc.querySelector('#coach-workspace [role="status"]');
    expect(loading).not.toBeNull();
    expect(loading.textContent).toBe('Loading your Coach workspace');
    expect(loading.hidden).toBe(false);
    expect(doc.getElementById('coach-pitch').hidden).toBe(true);
    expect(doc.getElementById('coach-form').hidden).toBe(true);

    clients.resolve();
    await settle();
    expect(doc.querySelector('#coach-workspace [role="status"]')).toBeNull();
    expect(doc.getElementById('coach-loading')).toBeNull();
    expect(doc.getElementById('coach-form').hidden).toBe(false);
    window.close();
  });

  it('removes the loading state on the error path and keeps the existing error behaviour', async () => {
    const window = boot(async (url) => {
      if (String(url) === '/api/coach/clients') return { ok: false, status: 401, json: async () => ({ error: 'Unauthorised' }) };
      return ok({});
    });
    await settle();
    const doc = window.document;
    expect(doc.getElementById('coach-loading')).toBeNull();
    expect(doc.getElementById('coach-pitch').hidden).toBe(false);
    expect(doc.getElementById('coach-error').hidden).toBe(false);
    expect(doc.getElementById('coach-error').textContent).toMatch(/Unauthorised/);
    expect(window.localStorage.getItem('fm_token')).toBeNull();
    window.close();
  });
});
