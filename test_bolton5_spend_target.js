/** Bolt-On 5 PR B: receipt-only weekly spend target and swaps, plus S1 to S6 carry-forwards. */
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://test:test@localhost:5432/test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';

const USER_ID = '3f1c2b9a-7d4e-4a55-9b1e-0c6f2d8a4e71';
const OTHER_ID = '5a7e1d22-1c3b-4f60-8a9d-2b4c6e8f0a13';

const db = { prices: [], pantry: [], lists: [], settings: {}, seq: 0, calls: [], failPrune: false };

function cmpRows(a, b) { // newest first
  if (a.receipt_date !== b.receipt_date) return a.receipt_date < b.receipt_date ? 1 : -1;
  return b.id - a.id;
}

function fakeQuery(sql, params) {
  db.calls.push({ sql, params });
  if (/^\s*INSERT INTO user_item_prices/.test(sql)) {
    let n = 0;
    for (let i = 0; i < params.length; i += 7) {
      const row = {
        user_id: params[i], item_key: params[i + 1], item_name: params[i + 2],
        price_cents: params[i + 3], quantity_label: params[i + 4], unit_price_cents: params[i + 5], receipt_date: params[i + 6],
      };
      const dupe = /NOT EXISTS/.test(sql) && db.prices.some((e) => e.user_id === row.user_id && e.item_key === row.item_key
        && e.receipt_date === row.receipt_date && e.price_cents === row.price_cents); // null === null is the IS NOT DISTINCT FROM case
      if (dupe) continue;
      db.prices.push({ ...row, id: ++db.seq, created_at: db.seq });
      n += 1;
    }
    return Promise.resolve({ rows: [], rowCount: n });
  }
  if (/^\s*DELETE FROM user_item_prices/.test(sql)) {
    if (db.failPrune) return Promise.reject(new Error('prune down'));
    const uid = params[0];
    const mine = db.prices.filter((r) => r.user_id === uid);
    const drop = new Set();
    if (/PARTITION BY item_key/.test(sql)) {
      const keys = new Set(params[1]);
      for (const k of keys) mine.filter((r) => r.item_key === k).sort(cmpRows).slice(20).forEach((r) => drop.add(r.id));
    } else {
      mine.sort(cmpRows).slice(2000).forEach((r) => drop.add(r.id));
    }
    db.prices = db.prices.filter((r) => !drop.has(r.id));
    return Promise.resolve({ rows: [], rowCount: drop.size });
  }
  if (/FROM user_item_prices/.test(sql)) {
    const keys = /ANY\(\$2\)/.test(sql) ? params[1] : null;
    return Promise.resolve({ rows: db.prices.filter((r) => r.user_id === params[0] && (!keys || keys.includes(r.item_key))).sort(cmpRows) });
  }
  if (/^\s*INSERT INTO user_pantry/.test(sql)) {
    const [user_id, item_key, item_name, in_pantry, source] = params;
    let row = db.pantry.find((r) => r.user_id === user_id && r.item_key === item_key);
    if (!row) { row = { user_id, item_key }; db.pantry.push(row); }
    Object.assign(row, { item_name, in_pantry, source, updated_at: new Date('2026-12-23T00:00:00Z') });
    return Promise.resolve({ rows: [row] });
  }
  if (/^\s*DELETE FROM user_pantry/.test(sql)) {
    db.pantry = db.pantry.filter((r) => !(r.user_id === params[0] && params[1].includes(r.item_key)));
    return Promise.resolve({ rows: [] });
  }
  if (/FROM user_pantry/.test(sql)) {
    return Promise.resolve({ rows: db.pantry.filter((r) => r.user_id === params[0]).sort((a, b) => (a.item_name < b.item_name ? -1 : 1)) });
  }
  if (/FROM shopping_lists/.test(sql)) {
    if (/WHERE id = \$1/.test(sql)) return Promise.resolve({ rows: db.lists.filter((l) => String(l.id) === String(params[0]) && l.user_id === params[1]) });
    return Promise.resolve({ rows: db.lists.filter((l) => l.user_id === params[0]) });
  }
  if (/^\s*SELECT settings FROM users/.test(sql)) return Promise.resolve({ rows: [{ settings: db.settings[params[0]] || {} }] });
  if (/^\s*UPDATE users SET settings/.test(sql)) {
    // Emulates the single atomic jsonb UPDATE (set: jsonb_build_object, clear: minus key).
    db.updates = (db.updates || 0) + 1;
    const cur = db.settings[params[0]];
    const base = cur && typeof cur === 'object' && !Array.isArray(cur) ? { ...cur } : {};
    if (/jsonb_build_object\('weeklySpendTargetCents', \$2::int\)/.test(sql)) base.weeklySpendTargetCents = params[1];
    else if (/- 'weeklySpendTargetCents'/.test(sql)) delete base.weeklySpendTargetCents;
    else throw new Error('unexpected settings update: ' + sql);
    db.settings[params[0]] = base;
    return Promise.resolve({ rows: [], rowCount: 1 });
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
const pm = require('./lib/price-memory');
const st = require('./lib/spend-target-swaps');

const token = jwt.sign({ userId: USER_ID, name: 'Me' }, process.env.JWT_SECRET);
const auth = { Authorization: `Bearer ${token}` };
const pool = () => require('./server/storage.js').__profileTx.pool;

const CHAIN = /woolworths|woolies|\bcoles\b|\baldi\b|\biga\b|costco|harris farm|foodworks/i;
const BANNED = /\b(budget|cheap|cheaper|cheapest|saving|savings|special|specials|shelf price|supermarket|catalogue|trolley)\b|grok|google|gemini|xai|pty ltd|inc\. gst/i;
const DASHES = /[–—]/;

function seedPrice(name, cents, date, user = USER_ID) {
  const key = pm.priceMemoryKey(name);
  db.prices.push({ id: ++db.seq, created_at: db.seq, user_id: user, item_key: key, item_name: name, price_cents: cents, quantity_label: null, unit_price_cents: null, receipt_date: date });
}

beforeEach(() => {
  db.prices = []; db.pantry = []; db.lists = []; db.settings = {}; db.calls = []; db.failPrune = false;
  userExists = true;
});

describe('S4 size-aware keys', () => {
  it('keeps sizes apart and ignores case and whitespace', () => {
    expect(pm.priceMemoryKey('Milk 1L')).not.toBe(pm.priceMemoryKey('Milk 2L'));
    expect(pm.priceMemoryKey('Greek Yogurt 500g')).not.toBe(pm.priceMemoryKey('Greek Yogurt 1kg'));
    expect(pm.priceMemoryKey('  MILK   1 l ')).toBe(pm.priceMemoryKey('milk 1L'));
    expect(pm.priceMemoryKey('Milk 1 litre')).toBe(pm.priceMemoryKey('milk 1l'));
    expect(pm.priceMemoryKey('Flour 1.5kg')).toBe('flour 1.5kg');
    expect(pm.priceMemoryKey('Eggs 12pk')).not.toBe(pm.priceMemoryKey('Eggs'));
    expect(pm.priceMemoryKey('Eggs 12 pack')).toBe(pm.priceMemoryKey('eggs 12pk'));
    expect(pm.priceMemoryKey('Juice 250ml')).toBe('juice 250ml');
    expect(pm.priceMemoryKey('Cola 24 x 375ml')).toBe('cola 24x 375ml');
    expect(pm.priceMemoryKey('Milk')).toBe(pm.normaliseItemKey('Milk'));
    expect(pm.priceMemoryKey('Woolworths')).toBe('');
  });
  it('the shared meal plan itemKey is untouched', () => {
    const engine = require('./lib/meal-plan-engine');
    expect(engine.itemKey('Milk 1L')).toBe(engine.itemKey('Milk 2L'));
  });
  it('old rows stored under the old key are read and updated by recomputed key', async () => {
    db.prices.push({ id: ++db.seq, created_at: db.seq, user_id: USER_ID, item_key: 'milk l', item_name: 'Milk 2L', price_cents: 300, receipt_date: '2026-12-01' });
    db.pantry.push({ user_id: USER_ID, item_key: 'milk l', item_name: 'Milk 2L', in_pantry: true, source: 'manual', updated_at: new Date('2026-12-01') });
    const prices = await pm.getLatestItemPrices(pool(), USER_ID, ['milk 2l']);
    expect(prices).toHaveLength(1);
    expect(prices[0].itemKey).toBe('milk 2l');
    expect(await pm.getLatestItemPrices(pool(), USER_ID, ['Milk 1L'])).toEqual([]);
    const items = await pm.getPantryItems(pool(), USER_ID);
    expect(items[0].itemKey).toBe('milk 2l');
    await pm.setPantryItem(pool(), { userId: USER_ID, itemName: 'Milk 2L', inPantry: false });
    expect(db.pantry).toHaveLength(1);
    expect(db.pantry[0].item_key).toBe('milk 2l');
    expect(db.pantry[0].in_pantry).toBe(false);
  });
});

describe('S5 dedupe and retention', () => {
  const lines = [{ name: 'Kale', price: 3 }, { name: 'Kale', price: 3 }, { name: 'Kale', price: 4 }, { name: 'Oats', quantity: 1 }];
  it('collapses duplicates in one scan and does not append on a same day rescan', async () => {
    const r1 = await pm.recordReceiptItemPrices(pool(), { userId: USER_ID, lines, receiptDate: '2026-12-23' });
    const first = db.prices.length;
    expect(first).toBe(r1.stored);
    expect(db.prices.filter((r) => r.item_key === 'kale')).toHaveLength(2);
    await pm.recordReceiptItemPrices(pool(), { userId: USER_ID, lines, receiptDate: '2026-12-23' });
    expect(db.prices).toHaveLength(first);
    await pm.recordReceiptItemPrices(pool(), { userId: USER_ID, lines, receiptDate: '2026-12-24' });
    expect(db.prices.length).toBeGreaterThan(first);
    expect(db.calls.some((c) => /IS NOT DISTINCT FROM/.test(c.sql))).toBe(true);
  });
  it('keeps at most 20 rows per item, oldest removed first', async () => {
    for (let d = 1; d <= 25; d += 1) {
      await pm.recordReceiptItemPrices(pool(), { userId: USER_ID, lines: [{ name: 'Kale', price: 3 }], receiptDate: `2026-11-${String(d).padStart(2, '0')}` });
    }
    const kale = db.prices.filter((r) => r.item_key === 'kale');
    expect(kale).toHaveLength(20);
    expect(kale.map((r) => r.receipt_date).sort()[0]).toBe('2026-11-06');
  });
  it('keeps at most 2000 rows per user and never touches another user', async () => {
    for (let i = 0; i < 2005; i += 1) seedPrice(`Item ${i}`, 100, '2026-10-01');
    seedPrice('Other thing', 100, '2026-10-01', OTHER_ID);
    await pm.recordReceiptItemPrices(pool(), { userId: USER_ID, lines: [{ name: 'Kale', price: 3 }], receiptDate: '2026-12-23' });
    expect(db.prices.filter((r) => r.user_id === USER_ID)).toHaveLength(2000);
    expect(db.prices.filter((r) => r.user_id === OTHER_ID)).toHaveLength(1);
    expect(db.prices.some((r) => r.item_key === 'kale')).toBe(true);
  });
  it('a prune failure does not break the write', async () => {
    db.failPrune = true;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await pm.recordReceiptItemPrices(pool(), { userId: USER_ID, lines: [{ name: 'Kale', price: 3 }], receiptDate: '2026-12-23' });
    expect(r.stored).toBe(1);
    warn.mockRestore();
  });
});

describe('S6 markup is removed whole', () => {
  const cases = [
    ['<script>alert(1)</script>Kale', 'Kale'],
    ['<b>Kale</b>', 'Kale'],
    ['&lt;script&gt;alert(1)&lt;/script&gt;Kale', 'Kale'],
    ['&#60;b&#62;Kale&#60;/b&#62;', 'Kale'],
    ['&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;Kale', 'Kale'],
    ['<img src=x onerror=alert(1)>Milk', 'Milk'],
    ['<style>p{color:red}</style>Rice', 'Rice'],
    ['Oats<!-- hidden -->', 'Oats'],
    ['Kale<script>alert(1)', 'Kale'],
    ['<SCRIPT src=//x.test/a.js></SCRIPT>Beans', 'Beans'],
  ];
  it.each(cases)('cleans %s', (input, want) => {
    const out = pm.cleanItemName(input);
    expect(out).toBe(want);
    expect(out).not.toMatch(/script|alert|onerror|<|>/i);
    expect(pm.priceMemoryKey(input)).toBe(pm.priceMemoryKey(want));
  });
  it('a split tag trick leaves nothing behind', () => {
    expect(pm.cleanItemName('<scr<script>ipt>alert(1)</script>Corn')).not.toMatch(/script|alert|<|>/i);
  });
  it('keeps normal names', () => {
    expect(pm.cleanItemName("Kellogg's Corn Flakes 500g")).toBe("Kellogg's Corn Flakes 500g");
    expect(pm.cleanItemName('Ben &amp; Jerry')).toBe('Ben & Jerry');
  });
  it('stored names from a scan carry no markup', async () => {
    await pm.recordReceiptItemPrices(pool(), { userId: USER_ID, lines: [{ name: '<script>alert(1)</script>Kale', price: 3 }], receiptDate: '2026-12-23' });
    expect(db.prices[0].item_name).toBe('Kale');
    expect(db.prices[0].item_key).toBe('kale');
  });
});

describe('S3 privacy page', () => {
  const html = fs.readFileSync(path.join(__dirname, 'public', 'privacy.html'), 'utf8');
  it('discloses automatic saving of signed-in receipt scans', () => {
    expect(html).toContain("If you are signed in, FitMunch also automatically saves the item names, prices, quantities and unit prices (when the receipt shows them), and the scan date from each receipt you scan to your account's receipt price history, so you can use your own past prices on your shopping lists. The receipt photo itself is not saved. Receipt scans you do without signing in are not saved to any account.");
    expect(html).toContain('For signed-in scans, the extracted item names, prices, quantities, unit prices, and scan date are also saved automatically to your receipt price history.');
    expect(html).toMatch(/saved receipt price history and pantry items are deleted/);
    expect(html).toContain('Monthly AI feature usage counts (your account ID, month, feature name, count, and last-updated date, with no name, email, or message content) are kept after deletion; any daily counters are deleted automatically after 90 days.');
    expect(html).toContain('Last updated: 24 December 2026');
  });
});

describe('S2 scan date on price rows', () => {
  it('GET /api/price-memory carries scanDate and scanDateLabel next to receiptDate', async () => {
    seedPrice('Kale', 300, '2026-12-23');
    const res = await request(app).get('/api/price-memory').set(auth).expect(200);
    expect(res.body.prices[0]).toMatchObject({ receiptDate: '2026-12-23', scanDate: '2026-12-23', scanDateLabel: 'Scan date: 23 Dec 2026' });
    expect(JSON.stringify(res.body)).not.toMatch(/checkout|printed/i);
  });
});

function listRow(id, items, user = USER_ID) {
  return { id, user_id: user, name: 'Week list', items: JSON.stringify(items), created_at: new Date() };
}

describe('S1 receipt view', () => {
  beforeEach(() => {
    db.lists.push(listRow(7, [
      { name: 'Brown rice', qty: '1', unit: 'kg', category: 'grains', checked: false },
      { name: 'Kale', qty: '1', unit: '', category: 'vegetables', checked: true },
      { name: 'Milk 1L', qty: '2', unit: '', category: 'dairy', checked: false },
    ]));
    seedPrice('Kale', 350, '2026-12-23');
    seedPrice('Milk 2L', 500, '2026-12-22');
    db.pantry.push({ user_id: USER_ID, item_key: 'brown rice', item_name: 'Brown rice', in_pantry: true, source: 'manual', updated_at: new Date() });
    db.pantry.push({ user_id: USER_ID, item_key: 'kale', item_name: 'Kale', in_pantry: false, source: 'manual', updated_at: new Date() });
  });
  it('flags pantry items by stored index and keeps everything', async () => {
    const res = await request(app).get('/api/shopping-list/7/receipt-view').set(auth).expect(200);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(res.body.listId).toBe(7);
    expect(res.body.items.map((i) => i.index)).toEqual([0, 1, 2]);
    expect(res.body.items.map((i) => i.inPantry)).toEqual([true, false, false]);
    expect(res.body.hiddenCount).toBe(1);
    const kale = res.body.items[1];
    expect(kale).toMatchObject({ priceCents: 350, scanDate: '2026-12-23', scanDateLabel: 'Scan date: 23 Dec 2026', checked: true });
    expect(res.body.items[2].priceCents).toBeNull();
    expect(res.body.items[2].scanDate).toBeNull();
    expect(res.body.pantry.length).toBe(2);
    expect(res.body.prices.every((p) => p.scanDate && /^Scan date: /.test(p.scanDateLabel))).toBe(true);
    expect(db.lists[0].items).toContain('Brown rice');
  });
  it('uses the newest list for /api/shopping-view and 404s for another user', async () => {
    const res = await request(app).get('/api/shopping-view').set(auth).expect(200);
    expect(res.body.listId).toBe(7);
    db.lists.push(listRow(8, [{ name: 'Tofu' }], OTHER_ID));
    await request(app).get('/api/shopping-list/8/receipt-view').set(auth).expect(404);
    await request(app).get('/api/shopping-list/abc/receipt-view').set(auth).expect(404);
  });
  it('an empty account still answers with no prices', async () => {
    db.lists = []; db.prices = [];
    const res = await request(app).get('/api/shopping-view').set(auth).expect(200);
    expect(res.body).toMatchObject({ listId: null, items: [], hasPrices: false });
  });
  it('the existing shopping list route is not rerouted by the new mount', async () => {
    const res = await request(app).get('/api/shopping-list/7').set(auth);
    expect(res.body).not.toHaveProperty('spend');
    expect(res.body).not.toHaveProperty('hiddenCount');
  });
  it('is store neutral, free of dashes and banned words', async () => {
    db.lists[0].items = JSON.stringify([{ name: 'Coles Kale', category: 'vegetables' }]);
    const res = await request(app).get('/api/shopping-list/7/receipt-view?targetCents=100').set(auth).expect(200);
    const json = JSON.stringify(res.body);
    expect(json).not.toMatch(CHAIN);
    expect(json).not.toMatch(DASHES);
    expect(json).not.toMatch(BANNED);
  });
});

describe('auth and validation', () => {
  it('new endpoints answer 401 without a good token or for a deleted account', async () => {
    for (const [m, u] of [['get', '/api/shopping-list/7/receipt-view'], ['post', '/api/shopping-list/7/receipt-view'], ['get', '/api/shopping-view'], ['get', '/api/spend-target'], ['put', '/api/spend-target']]) {
      await request(app)[m](u).expect(401);
      await request(app)[m](u).set('Authorization', 'Bearer nope').expect(401);
    }
    userExists = false;
    await request(app).get('/api/spend-target').set(auth).expect(401);
    await request(app).get('/api/shopping-view').set(auth).expect(401);
  });
  it('rejects an invalid target with 400', async () => {
    for (const bad of ['0', '-5', '1.5', 'abc', '1000001']) {
      await request(app).get(`/api/shopping-view?targetCents=${bad}`).set(auth).expect(400);
    }
    for (const bad of [0, -1, 2.5, 'x', 10000001, {}, true]) {
      await request(app).put('/api/spend-target').set(auth).send({ targetCents: bad }).expect(400);
    }
    await request(app).put('/api/spend-target').set(auth).send({}).expect(400);
    await request(app).put('/api/spend-target').set(auth).send({ target: '12.345' }).expect(400);
    await request(app).post('/api/shopping-list/7/receipt-view').set(auth).send({ swaps: 'nope{' }).expect(400);
  });
  it('stores, reads and clears the target in the user settings', async () => {
    db.settings[USER_ID] = { aiDataConsent: true };
    let res = await request(app).put('/api/spend-target').set(auth).send({ targetCents: 12000 }).expect(200);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(res.body.targetCents).toBe(12000);
    expect(db.settings[USER_ID]).toEqual({ aiDataConsent: true, weeklySpendTargetCents: 12000 });
    res = await request(app).get('/api/spend-target').set(auth).expect(200);
    expect(res.body.targetCents).toBe(12000);
    res = await request(app).put('/api/spend-target').set(auth).send({ target: '85.50' }).expect(200);
    expect(res.body.targetCents).toBe(8550);
    res = await request(app).put('/api/spend-target').set(auth).send({ targetCents: null }).expect(200);
    expect(res.body.targetCents).toBeNull();
    expect(db.settings[USER_ID]).toEqual({ aiDataConsent: true });
  });
  it('keeps other settings keys and writes with one atomic UPDATE', async () => {
    db.settings[USER_ID] = { aiDataConsent: true, theme: 'dark', nested: { a: 1 } };
    db.updates = 0;
    await request(app).put('/api/spend-target').set(auth).send({ targetCents: 5000 }).expect(200);
    expect(db.updates).toBe(1);
    expect(db.settings[USER_ID]).toEqual({ aiDataConsent: true, theme: 'dark', nested: { a: 1 }, weeklySpendTargetCents: 5000 });
    await request(app).put('/api/spend-target').set(auth).send({ targetCents: null }).expect(200);
    expect(db.updates).toBe(2);
    expect(db.settings[USER_ID]).toEqual({ aiDataConsent: true, theme: 'dark', nested: { a: 1 } });
    const sqls = db.calls.filter((c) => /UPDATE users SET settings/.test(String(c.sql || c[0] || '')));
    expect(sqls.every((c) => !/SELECT/.test(String(c.sql || c[0])))).toBe(true);
  });
});

describe('spend target math', () => {
  it('parseSpendTarget', () => {
    expect(st.parseSpendTarget(120)).toBe(12000);
    expect(st.parseSpendTarget('85.5')).toBe(8550);
    expect(st.parseSpendTarget('10000')).toBe(1000000);
    for (const bad of [0, -1, '10000.01', '1.234', 'abc', '', null, undefined, NaN, Infinity, '1e3', 10001, []]) expect(st.parseSpendTarget(bad)).toBeNull();
  });

  const prices = [
    { itemKey: 'kale', itemName: 'Kale', priceCents: 400, receiptDate: '2026-12-20' },
    { itemKey: 'spinach', itemName: 'Spinach', priceCents: 250, receiptDate: '2026-12-21' },
    { itemKey: 'broccoli', itemName: 'Broccoli', priceCents: 150, receiptDate: '2026-12-22' },
    { itemKey: 'chicken breast 1kg', itemName: 'Chicken breast 1kg', priceCents: 1200, receiptDate: '2026-12-22' },
    { itemKey: 'beef mince 500g', itemName: 'Beef mince 500g', priceCents: 900, receiptDate: '2026-12-22' },
    { itemKey: 'rice', itemName: 'Rice', priceCents: null, receiptDate: '2026-12-22' },
  ];
  const items = [
    { index: 0, name: 'Kale', category: 'vegetables' },
    { index: 1, name: 'Chicken breast', category: 'meat' },
    { index: 2, name: 'Rice', category: 'grains' },
  ];

  it('no target', () => {
    const r = st.computeSpendTarget({ items, prices, targetCents: null });
    expect(r).toMatchObject({ status: 'no_target', withinTarget: null, knownTotalCents: 1600, pricedCount: 2, targetCents: null });
  });
  it('within target', () => {
    const r = st.computeSpendTarget({ items: items.slice(0, 2), prices, targetCents: 2000 });
    expect(r).toMatchObject({ status: 'within_target', withinTarget: true, overByCents: 0, unpricedCount: 0 });
  });
  it('lists unpriced items and never invents a price', () => {
    const r = st.computeSpendTarget({ items, prices, targetCents: 5000 });
    expect(r.status).toBe('missing_prices');
    expect(r.withinTarget).toBeNull();
    expect(r.unpricedItems).toEqual(['Rice']);
    expect(r.knownTotalCents).toBe(1600);
    const r2 = st.computeSpendTarget({ items: [{ index: 0, name: 'Tofu', category: 'other' }], prices, targetCents: 100 });
    expect(r2).toMatchObject({ knownTotalCents: 0, pricedCount: 0, unpricedCount: 1, status: 'missing_prices' });
  });
  it('matches sizes exactly and falls back only on one unsized match', () => {
    const p = [
      { itemKey: 'milk 2l', itemName: 'Milk 2L', priceCents: 300, receiptDate: '2026-12-20' },
      { itemKey: 'yogurt 500g', itemName: 'Yogurt 500g', priceCents: 400, receiptDate: '2026-12-20' },
      { itemKey: 'yogurt 1kg', itemName: 'Yogurt 1kg', priceCents: 700, receiptDate: '2026-12-20' },
    ];
    const run = (name) => st.computeSpendTarget({ items: [{ index: 0, name }], prices: p, targetCents: 99999 });
    expect(run('Milk 2L').knownTotalCents).toBe(300);
    expect(run('Milk').knownTotalCents).toBe(300);
    expect(run('Milk 1L').knownTotalCents).toBe(0);
    expect(run('Yogurt').knownTotalCents).toBe(0);
    expect(run('Yogurt 1kg').knownTotalCents).toBe(700);
  });
  it('suggests swaps only from the user priced items in the same category', () => {
    const r = st.computeSpendTarget({ items: [{ index: 0, name: 'Kale', category: 'vegetables' }, { index: 1, name: 'Chicken breast 1kg', category: 'meat' }], prices, targetCents: 1300 });
    expect(r.status).toBe('swaps_suggested');
    expect(r.suggestions).toHaveLength(1);
    expect(r.suggestions[0]).toMatchObject({ index: 1, from: 'Chicken breast 1kg', to: 'Beef mince 500g', reductionCents: 300, toScanDate: '2026-12-22', fromScanDate: '2026-12-22' });
    expect(r.suggestions[0].toScanDateLabel).toBe('Scan date: 22 Dec 2026');
    const all = st.computeSpendTarget({ items, prices, targetCents: 100 });
    const names = new Set(prices.filter((x) => x.priceCents).map((x) => x.itemName));
    for (const s of all.suggestions) {
      expect(names.has(s.to)).toBe(true);
      expect(s.toPriceCents).toBeLessThan(s.fromPriceCents);
      expect(st.categoryOfName(s.to)).toBe(st.categoryOfName(s.from));
    }
    expect(all.suggestions.some((s) => /rice/i.test(s.to))).toBe(false);
  });
  it('is deterministic, greedy, capped at 5 and stops once under target', () => {
    const many = [];
    const list = [];
    for (let i = 0; i < 8; i += 1) {
      const L = String.fromCharCode(97 + i);
      list.push({ index: i, name: `Veg${L} spinach`, category: 'vegetables' });
      many.push({ itemKey: `veg${L} spinach`, itemName: `Veg${L} spinach`, priceCents: 1000 + i * 10, receiptDate: '2026-12-20' });
      many.push({ itemKey: `kale ${L}`, itemName: `Kale ${L}`, priceCents: 100 + i, receiptDate: '2026-12-20' });
    }
    const a = st.computeSpendTarget({ items: list, prices: many, targetCents: 1 });
    const b = st.computeSpendTarget({ items: list.slice().reverse(), prices: many.slice().reverse(), targetCents: 1 });
    expect(a.suggestions).toHaveLength(5);
    expect(a.suggestions.map((s) => s.reductionCents)).toEqual([...a.suggestions.map((s) => s.reductionCents)].sort((x, y) => y - x));
    expect(new Set(a.suggestions.map((s) => s.to)).size).toBe(5);
    expect(b.suggestions.map((s) => `${s.from}>${s.to}`)).toEqual(a.suggestions.map((s) => `${s.from}>${s.to}`));
    const stop = st.computeSpendTarget({ items: list, prices: many, targetCents: a.knownTotalCents - 800 });
    expect(stop.suggestions.length).toBe(1);
  });
  it('applySwaps only accepts names in the receipt prices and leaves stored items alone', () => {
    const src = items.map((i) => ({ ...i }));
    const out = st.applySwaps(src, [{ index: 0, to: 'Spinach' }, { index: 1, to: 'Invented thing' }], prices);
    expect(out.applied).toHaveLength(1);
    expect(out.applied[0]).toMatchObject({ index: 0, from: 'Kale', to: 'Spinach', toScanDate: expect.any(String) });
    expect(out.applied[0].toPriceCents).toBe(250);
    expect(out.items[0].name).toBe('Spinach');
    expect(src[0].name).toBe('Kale');
    const r = st.computeSpendTarget({ items: out.items, prices, targetCents: 5000, swaps: out.applied });
    expect(r.knownTotalCents).toBe(250 + 1200);
  });
  it('applySwaps ignores swaps the engine could not suggest', () => {
    const ps = [
      ...prices,
      { itemKey: 'beef mince 500g', itemName: 'Beef mince 500g', priceCents: 900, receiptDate: '2026-12-22' },
      { itemKey: 'apple', itemName: 'Apple', priceCents: 100, receiptDate: '2026-12-22' },
      { itemKey: 'lettuce', itemName: 'Lettuce', priceCents: 500, receiptDate: '2026-12-22' },
    ];
    const run = (swap, extra = {}, list = items) => st.applySwaps(list.map((i) => ({ ...i })), [swap], ps, extra);
    expect(run({ index: 0, to: 'Spinach' }).applied).toHaveLength(1);
    // cross-category
    expect(run({ index: 0, to: 'Apple' }).applied).toHaveLength(0);
    expect(run({ index: 1, to: 'Spinach' }).applied).toHaveLength(0);
    // higher price than the original item
    expect(run({ index: 0, to: 'Lettuce' }).applied).toHaveLength(0);
    // same base item
    expect(run({ index: 0, to: 'Kale' }).applied).toHaveLength(0);
    // already on the list, including a hidden pantry item
    expect(run({ index: 0, to: 'Spinach' }, { listNames: ['Spinach'] }).applied).toHaveLength(0);
    const withSpinach = [...items, { index: 3, name: 'Spinach', category: 'vegetables' }];
    expect(run({ index: 0, to: 'Spinach' }, {}, withSpinach).applied).toHaveLength(0);
    // in the pantry
    expect(run({ index: 0, to: 'Spinach' }, { pantryKeys: new Set(['spinach']) }).applied).toHaveLength(0);
    // original item has no receipt price
    expect(run({ index: 2, to: 'Spinach' }).applied).toHaveLength(0);
    const r = run({ index: 0, to: 'Apple' });
    expect(r.items[0].name).toBe('Kale');
  });
  it('the endpoint ignores a cross-category, higher-price, on-list or pantry swap request', async () => {
    db.lists.push(listRow(11, [{ name: 'Kale', category: 'vegetables' }, { name: 'Spinach', category: 'vegetables' }, { name: 'Chicken breast 1kg', category: 'meat' }]));
    seedPrice('Kale', 400, '2026-12-20'); seedPrice('Spinach', 250, '2026-12-21');
    seedPrice('Broccoli', 150, '2026-12-22'); seedPrice('Chicken breast 1kg', 1200, '2026-12-22');
    seedPrice('Lettuce', 900, '2026-12-22');
    const post = (swap) => request(app).post('/api/shopping-list/11/receipt-view').set(auth).send({ targetCents: 100, swaps: [swap] }).expect(200);
    expect((await post({ index: 0, to: 'Broccoli' })).body.appliedSwaps).toHaveLength(1);
    expect((await post({ index: 0, to: 'Spinach' })).body.appliedSwaps).toHaveLength(0);
    expect((await post({ index: 0, to: 'Lettuce' })).body.appliedSwaps).toHaveLength(0);
    expect((await post({ index: 2, to: 'Broccoli' })).body.appliedSwaps).toHaveLength(0);
    await request(app).put('/api/pantry').set(auth).send({ itemName: 'Broccoli', inPantry: true }).expect(200);
    expect((await post({ index: 0, to: 'Broccoli' })).body.appliedSwaps).toHaveLength(0);
  });
  it('the endpoint applies swaps in the view only', async () => {
    db.lists.push(listRow(9, [{ name: 'Kale', category: 'vegetables' }, { name: 'Chicken breast 1kg', category: 'meat' }]));
    for (const p of prices) if (p.priceCents) seedPrice(p.itemName, p.priceCents, p.receiptDate);
    const stored = db.lists[0].items;
    let res = await request(app).get('/api/shopping-list/9/receipt-view?targetCents=1300').set(auth).expect(200);
    expect(res.body.spend.status).toBe('swaps_suggested');
    expect(res.body.spend.disclaimer).toBe('Based on prices from your receipts. Check prices when you shop.');
    const sg = res.body.spend.suggestions[0];
    res = await request(app).post('/api/shopping-list/9/receipt-view').set(auth).send({ targetCents: 1300, swaps: [{ index: sg.index, to: sg.to }] }).expect(200);
    expect(res.body.appliedSwaps).toHaveLength(1);
    expect(res.body.items[sg.index].swappedTo).toBe(sg.to);
    expect(res.body.items[sg.index].swappedToPriceCents).toBe(sg.toPriceCents);
    expect(res.body.items[sg.index].swappedToScanDate).toBe(sg.toScanDate);
    expect(res.body.items[sg.index].swappedToScanDateLabel).toBe(sg.toScanDateLabel);
    expect(res.body.appliedSwaps[0]).toMatchObject({ to: sg.to, toPriceCents: sg.toPriceCents, toScanDate: sg.toScanDate });
    expect(res.body.spend.status).toBe('within_target');
    expect(db.lists[0].items).toBe(stored);
  });
  it('never suggests pantry items or items already on the stored list', async () => {
    db.lists.push(listRow(9, [{ name: 'Greek Yogurt 1kg', category: 'dairy' }, { name: 'Milk 1L', category: 'dairy' }, { name: 'Cheese 500g', category: 'dairy' }]));
    seedPrice('Greek Yogurt 1kg', 900, '2026-12-20');
    seedPrice('Milk 1L', 310, '2026-12-20');
    seedPrice('Cheese 500g', 800, '2026-12-20');
    seedPrice('Butter 250g', 400, '2026-12-20');
    await request(app).put('/api/pantry').set(auth).send({ itemName: 'Milk 1L', inPantry: true });
    const res = await request(app).get('/api/shopping-list/9/receipt-view?targetCents=500').set(auth).expect(200);
    expect(res.body.items[1].inPantry).toBe(true);
    const tos = res.body.spend.suggestions.map((x) => x.to);
    expect(tos).not.toContain('Milk 1L');
    expect(tos).not.toContain('Greek Yogurt 1kg');
    expect(tos).not.toContain('Cheese 500g');
  });
  it('computeSpendTarget skips pantry keys and any base on the stored list', () => {
    const p = [
      { itemKey: 'greek yogurt 1kg', itemName: 'Greek Yogurt 1kg', priceCents: 900, receiptDate: '2026-12-20' },
      { itemKey: 'milk 1l', itemName: 'Milk 1L', priceCents: 300, receiptDate: '2026-12-20' },
      { itemKey: 'butter 250g', itemName: 'Butter 250g', priceCents: 400, receiptDate: '2026-12-20' },
    ];
    const items = [{ index: 0, name: 'Greek Yogurt 1kg', category: 'dairy' }];
    const a = st.computeSpendTarget({ items, prices: p, targetCents: 100, pantryKeys: new Set(['milk 1l']) });
    expect(a.suggestions.map((x) => x.to)).toEqual(['Butter 250g']);
    const b = st.computeSpendTarget({ items, prices: p, targetCents: 100, listNames: ['Milk 2L', 'Butter'] });
    expect(b.suggestions).toEqual([]);
  });
  it('uses the stored target when none is passed', async () => {
    db.lists.push(listRow(9, [{ name: 'Kale', category: 'vegetables' }]));
    seedPrice('Kale', 400, '2026-12-20');
    db.settings[USER_ID] = { weeklySpendTargetCents: 300 };
    const res = await request(app).get('/api/shopping-list/9/receipt-view').set(auth).expect(200);
    expect(res.body.spend).toMatchObject({ targetCents: 300, overByCents: 100, withinTarget: false });
  });
});

describe('hygiene', () => {
  it('new and changed sources have no chain names, banned words, dashes or placeholder prices', () => {
    for (const f of ['lib/spend-target-swaps.js', 'lib/price-memory.js']) {
      const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
      expect(src).not.toMatch(DASHES);
      expect(src).not.toMatch(BANNED);
      expect(src.replace(/^const EXTRA_CHAINS.*$/m, '')).not.toMatch(CHAIN);
    }
    const spendSrc = fs.readFileSync(path.join(__dirname, 'lib/spend-target-swaps.js'), 'utf8');
    expect(spendSrc).not.toMatch(/public-specials-catalogue|catalogue/i);
  });
  it('the app page has no literal money amounts or banned words in the new code', () => {
    const html = fs.readFileSync(path.join(__dirname, 'public', 'app.html'), 'utf8');
    const block = html.slice(html.indexOf('// ── Receipt prices, pantry hiding'), html.indexOf('// ── SHOPPING LISTS'));
    expect(block.length).toBeGreaterThan(1000);
    expect(block).not.toMatch(/\$\d|A\$|AUD \d/);
    expect(block).not.toMatch(DASHES);
    expect(block).not.toMatch(/budget|cheap|saving|special|supermarket/i);
    expect(block).toContain('Scan a receipt while signed in to see your own prices here.');
    expect(block).toContain('Based on prices from your receipts. Check prices when you shop.');
  });
});
