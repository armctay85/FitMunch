/** Bolt-On 5 PR A: receipt-only price memory and a store-neutral pantry. */
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://test:test@localhost:5432/test';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';

const USER_ID = '3f1c2b9a-7d4e-4a55-9b1e-0c6f2d8a4e71';
const OTHER_ID = '5a7e1d22-1c3b-4f60-8a9d-2b4c6e8f0a13';

// Small in-memory fake for the new tables. Everything else answers with no rows.
const db = { prices: [], pantry: [], seq: 0, failPriceInsert: false, calls: [] };

function fakeQuery(sql, params) {
  db.calls.push({ sql, params });
  if (/^\s*INSERT INTO user_item_prices/.test(sql)) {
    if (db.failPriceInsert) return Promise.reject(Object.assign(new Error('db down'), { code: 'ECONNRESET' }));
    for (let i = 0; i < params.length; i += 7) {
      db.prices.push({
        id: ++db.seq,
        user_id: params[i], item_key: params[i + 1], item_name: params[i + 2],
        price_cents: params[i + 3], quantity_label: params[i + 4], unit_price_cents: params[i + 5],
        receipt_date: params[i + 6], created_at: db.seq,
      });
    }
    return Promise.resolve({ rows: [], rowCount: params.length / 7 });
  }
  if (/FROM user_item_prices/.test(sql)) {
    const keys = /ANY\(\$2\)/.test(sql) ? params[1] : null;
    const latest = new Map();
    db.prices
      .filter((r) => r.user_id === params[0] && (!keys || keys.includes(r.item_key)))
      .sort((a, b) => (a.receipt_date < b.receipt_date ? -1 : a.receipt_date > b.receipt_date ? 1 : a.created_at - b.created_at))
      .forEach((r) => latest.set(r.item_key, r));
    return Promise.resolve({ rows: [...latest.values()].sort((a, b) => (a.item_key < b.item_key ? -1 : 1)) });
  }
  if (/^\s*INSERT INTO user_pantry/.test(sql)) {
    const [user_id, item_key, item_name, in_pantry, source] = params;
    let row = db.pantry.find((r) => r.user_id === user_id && r.item_key === item_key);
    if (!row) { row = { user_id, item_key }; db.pantry.push(row); }
    Object.assign(row, { item_name, in_pantry, source, updated_at: new Date('2026-12-23T00:00:00Z') });
    return Promise.resolve({ rows: [row] });
  }
  if (/FROM user_pantry/.test(sql)) {
    return Promise.resolve({ rows: db.pantry.filter((r) => r.user_id === params[0]).sort((a, b) => (a.item_name < b.item_name ? -1 : 1)) });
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
let userExists = true;
jest.mock('./server/storage.js', () => {
  const actual = jest.requireActual('./server/storage.js');
  return {
    ...actual,
    getUserById: jest.fn(async (id) => (userExists ? { id, email: 'me@example.com', subscriptionTier: 'free', settings: { aiDataConsent: true } } : undefined)),
    getProfile: jest.fn(async () => null),
  };
});

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('./server.js');
const receiptRouter = require('./receipt-scanner');
const aiUsage = require('./lib/ai-usage');
const pm = require('./lib/price-memory');
const engine = require('./lib/meal-plan-engine');

const JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';
const token = jwt.sign({ userId: USER_ID, name: 'Me' }, JWT_SECRET);
const auth = { Authorization: `Bearer ${token}` };
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

const CHAIN = /woolworths|woolies|\bcoles\b|\baldi\b|\biga\b|costco|harris farm|foodworks/i;
const BANNED = /\b(cheap|cheaper|cheapest|saving|savings|special|shelf price|budget)\b|grok|google|gemini|pty ltd|inc\. gst/i;
const DASHES = /[–—]/;

const HAUL = [
  { name: 'COLES FREE RANGE EGGS 12PK', quantity: 1, unit: 'each', price: 7.2, category: 'dairy' },
  { name: 'Chicken breast 1kg', quantity: 1, unit: 'kg', price: 12.5, unitPrice: 12.5, category: 'meat' },
  { name: 'Brown rice', quantity: 1, unit: 'each', price: 1, category: 'grains' },
  { name: 'Broccoli', quantity: 1, unit: 'each', category: 'vegetables' },
];

function scan() {
  return request(app).post('/api/receipt/scan').set(auth)
    .attach('receipt', TINY_PNG, { filename: 'receipt.png', contentType: 'image/png' });
}

beforeEach(() => {
  db.prices.length = 0; db.pantry.length = 0; db.calls.length = 0; db.failPriceInsert = false;
  userExists = true;
  jest.spyOn(aiUsage, 'checkAndConsume').mockResolvedValue({ allowed: true });
  receiptRouter._setVisionForTests(async () => ({ ok: true, text: JSON.stringify(HAUL) }));
});
afterEach(() => {
  receiptRouter._setVisionForTests(null);
  jest.restoreAllMocks();
});

describe('receipt scan stores prices with a receipt date', () => {
  it('stores rows, NULL for unknown prices, no invented $1, no chain name', async () => {
    const res = await scan().expect(200);
    expect(res.body.success).toBe(true);
    expect(db.prices.length).toBeGreaterThanOrEqual(3);
    for (const r of db.prices) {
      expect(r.user_id).toBe(USER_ID);
      expect(r.receipt_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(r.item_name).not.toMatch(CHAIN);
    }
    const eggs = db.prices.find((r) => /eggs/i.test(r.item_name));
    expect(eggs.item_name).toMatch(/free range eggs/i);
    expect(eggs.price_cents).toBe(720);
    const rice = db.prices.find((r) => /rice/i.test(r.item_name));
    expect(rice.price_cents).toBeNull();
    const broccoli = db.prices.find((r) => /broccoli/i.test(r.item_name));
    expect(broccoli.price_cents).toBeNull();
    expect(db.prices.some((r) => r.price_cents === 100)).toBe(false);
    const chicken = db.prices.find((r) => /chicken/i.test(r.item_name));
    expect(chicken.price_cents).toBe(1250);
    expect(chicken.quantity_label).toBe('1 kg');
  });

  it('a database error while storing does not change the scan response', async () => {
    const ok = await scan().expect(200);
    db.prices.length = 0;
    db.failPriceInsert = true;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await scan().expect(200);
    expect(res.body.success).toBe(true);
    expect(res.body.items.length).toBe(ok.body.items.length);
    expect(db.prices).toHaveLength(0);
    expect(warn).toHaveBeenCalled();
  });

  it('POST /api/receipt/first-scan writes nothing', async () => {
    const res = await request(app).post('/api/receipt/first-scan').field('aiConsent', 'true')
      .attach('receipt', TINY_PNG, { filename: 'receipt.png', contentType: 'image/png' })
      .expect(200);
    expect(res.body.success).toBe(true);
    expect(db.prices).toHaveLength(0);
    expect(db.calls.some((c) => /user_item_prices/.test(c.sql) && !/CREATE/.test(c.sql))).toBe(false);
  });
});

describe('price memory reads', () => {
  it('GET /api/price-memory returns only dated, store neutral rows', async () => {
    await scan().expect(200);
    db.prices.push({ id: 99, user_id: USER_ID, item_key: 'bad', item_name: 'Woolworths Milk', price_cents: 300, receipt_date: null, created_at: 99 });
    db.prices.push({ id: 100, user_id: USER_ID, item_key: 'milk', item_name: 'Coles Milk 2L', price_cents: 300, receipt_date: '2026-12-01', created_at: 100 });
    db.prices.push({ id: 101, user_id: OTHER_ID, item_key: 'tofu', item_name: 'Tofu', price_cents: 400, receipt_date: '2026-12-01', created_at: 101 });
    const res = await request(app).get('/api/price-memory').set(auth).expect(200);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(res.body.success).toBe(true);
    expect(res.body.prices.length).toBeGreaterThan(0);
    for (const p of res.body.prices) {
      expect(p.receiptDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    const milk = res.body.prices.find((p) => /milk/i.test(p.itemName));
    expect(milk.itemName).toBe('Milk 2L');
    expect(res.body.prices.some((p) => /tofu/i.test(p.itemName))).toBe(false);
    expect(res.body.prices.some((p) => p.itemKey === 'bad')).toBe(false);
    const json = JSON.stringify(res.body);
    expect(json).not.toMatch(CHAIN);
    expect(json).not.toMatch(DASHES);
    expect(res.body.prices.find((p) => /rice/i.test(p.itemName)).priceCents).toBeNull();
  });

  it('filters by ?items= and returns the newest receipt', async () => {
    const lines = [{ name: 'Chicken breast', quantity: 1, unit: 'kg', price: 10, priceStatus: 'known' }];
    await pm.recordReceiptItemPrices(require('./server/storage.js').__profileTx.pool, { userId: USER_ID, lines, receiptDate: '2026-11-01' });
    await pm.recordReceiptItemPrices(require('./server/storage.js').__profileTx.pool, { userId: USER_ID, lines: [{ ...lines[0], price: 11 }], receiptDate: '2026-12-01' });
    const res = await request(app).get('/api/price-memory?items=Chicken%20breasts,%20nothing').set(auth).expect(200);
    expect(res.body.prices).toEqual([{ itemKey: 'chicken breast', itemName: 'Chicken breast', priceCents: 1100, receiptDate: '2026-12-01', scanDate: '2026-12-01', scanDateLabel: 'Scan date: 1 Dec 2026' }]);
  });

  it('keeps a bad receiptDate from being stored as given', async () => {
    const pool = require('./server/storage.js').__profileTx.pool;
    await pm.recordReceiptItemPrices(pool, { userId: USER_ID, lines: [{ name: 'Oats', price: 3 }], receiptDate: '2026-13-45' });
    expect(db.prices[0].receipt_date).toBe(pm.sydneyToday());
    expect(db.prices[0].receipt_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('drops a row that is only a chain name', async () => {
    const pool = require('./server/storage.js').__profileTx.pool;
    const r = await pm.recordReceiptItemPrices(pool, { userId: USER_ID, lines: [{ name: 'Woolworths', price: 3 }, { name: 'COLES', price: 2 }], receiptDate: '2026-12-01' });
    expect(r.stored).toBe(0);
    expect(db.prices).toHaveLength(0);
  });
});

describe('pantry', () => {
  it('sets, gets and toggles an item', async () => {
    let res = await request(app).put('/api/pantry').set(auth).send({ itemName: 'Brown Rice' }).expect(200);
    expect(res.body.item).toMatchObject({ itemName: 'Brown Rice', inPantry: true, source: 'manual', itemKey: 'brown rice' });
    res = await request(app).post('/api/pantry').set(auth).send({ itemName: 'Olive oil', source: 'receipt' }).expect(200);
    expect(res.body.item.source).toBe('receipt');
    res = await request(app).put('/api/pantry').set(auth).send({ itemName: 'brown rices', inPantry: false }).expect(200);
    expect(res.body.item.inPantry).toBe(false);
    res = await request(app).get('/api/pantry').set(auth).expect(200);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.items.find((i) => i.itemKey === 'brown rice').inPantry).toBe(false);
    expect(res.body.items.find((i) => i.itemKey === 'olive oil').inPantry).toBe(true);
  });

  it('strips chain names from pantry names', async () => {
    const res = await request(app).put('/api/pantry').set(auth).send({ itemName: 'Coles Greek Yoghurt' }).expect(200);
    expect(res.body.item.itemName).toBe('Greek Yoghurt');
    expect(JSON.stringify(res.body)).not.toMatch(CHAIN);
    await request(app).put('/api/pantry').set(auth).send({ itemName: 'Woolworths' }).expect(400);
  });

  it('rejects invalid bodies with 400', async () => {
    await request(app).put('/api/pantry').set(auth).send({}).expect(400);
    await request(app).put('/api/pantry').set(auth).send({ itemName: '   ' }).expect(400);
    await request(app).put('/api/pantry').set(auth).send({ itemName: 'x'.repeat(121) }).expect(400);
    await request(app).put('/api/pantry').set(auth).send({ itemName: 42 }).expect(400);
    await request(app).put('/api/pantry').set(auth).send({ itemName: 'Rice', inPantry: 'yes' }).expect(400);
    await request(app).put('/api/pantry').set(auth).send({ itemName: 'Rice', source: 'scraped' }).expect(400);
    expect(db.pantry).toHaveLength(0);
  });

  it('flags matching shopping items and keeps everything', () => {
    const plan = {
      days: [
        { meals: [{ ingredients: [{ item: 'Brown rice', qty: '100g' }, { item: 'Chicken breast', qty: '200g' }] }] },
        { meals: [{ ingredients: [{ item: 'Brown rice', qty: '100g' }, { item: 'Broccoli', qty: '1' }] }] },
      ],
    };
    const base = engine.aggregateShoppingList(plan);
    expect(engine.aggregateShoppingList(plan, {})).toEqual(base);
    expect(engine.aggregateShoppingList(plan, { pantryKeys: [] })).toEqual(base);
    for (const i of base) expect(i).not.toHaveProperty('inPantry');

    const keys = [pm.normaliseItemKey('Brown rices')];
    const flagged = engine.aggregateShoppingList(plan, { pantryKeys: keys });
    expect(flagged.map((i) => i.name)).toEqual(base.map((i) => i.name));
    expect(flagged.filter((i) => i.inPantry).map((i) => i.name)).toEqual(['Brown rice']);

    const viaRows = pm.applyPantryToShoppingList(base, [{ itemKey: 'brown rice', inPantry: true }, { itemKey: 'broccoli', inPantry: false }]);
    expect(viaRows.inPantryCount).toBe(1);
    const viaSet = pm.applyPantryToShoppingList(base, new Set(['broccoli']));
    expect(viaSet.inPantryCount).toBe(1);
    const none = pm.applyPantryToShoppingList(base, []);
    expect(none.inPantryCount).toBe(0);
    expect(none.items).toEqual(base);
  });
});

describe('auth', () => {
  it('returns 401 without a token', async () => {
    await request(app).get('/api/pantry').expect(401);
    await request(app).put('/api/pantry').send({ itemName: 'Rice' }).expect(401);
    await request(app).get('/api/price-memory').expect(401);
  });
  it('returns 401 for a bad token and for a deleted account', async () => {
    await request(app).get('/api/pantry').set('Authorization', 'Bearer nope').expect(401);
    userExists = false;
    const res = await request(app).get('/api/price-memory').set(auth).expect(401);
    expect(res.body.success).toBe(false);
    await request(app).put('/api/pantry').set(auth).send({ itemName: 'Rice' }).expect(401);
  });
});

describe('hygiene', () => {
  it('the new module has no chain names, banned words or dashes in copy', () => {
    const src = fs.readFileSync(path.join(__dirname, 'lib', 'price-memory.js'), 'utf8');
    expect(src).not.toMatch(DASHES);
    expect(src).not.toMatch(BANNED);
    // Chain names appear only in the strip patterns, never as literal copy.
    const outside = src.replace(/^const EXTRA_CHAINS.*$/m, '');
    expect(outside).not.toMatch(CHAIN);
  });
  it('adds both tables to the schema and the data export', () => {
    const { DDL } = require('./lib/db-migrate');
    expect(DDL).toMatch(/CREATE TABLE IF NOT EXISTS user_item_prices/);
    expect(DDL).toMatch(/CREATE TABLE IF NOT EXISTS user_pantry/);
    expect(fs.readFileSync(path.join(__dirname, 'api_server.js'), 'utf8')).toMatch(/'user_item_prices', 'user_pantry'\]/);
  });
});
