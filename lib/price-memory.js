'use strict';

/**
 * Receipt-only price memory and a user pantry. Store neutral.
 *
 * Prices come only from a receipt the user scanned. An unknown price stays
 * NULL. Every price that is stored or returned carries its receipt date.
 * No store chain name is stored or returned. This module owns no pool:
 * every data function takes a queryable with .query(sql, params).
 */

const express = require('express');
const { STORE_RE } = require('./store-neutral');
const { stripMarkup } = require('./strip-markup');
const { normaliseReceiptItems } = require('./receipt-lines');
const { attachApiJsonSanitizer } = require('./sanitize-api-json');

const MAX_NAME = 120;
const PRICE_MEMORY_WAIT_MS = 2500;
const PANTRY_WRITE_WAIT_MS = 8000;
const MAX_LINES = 200;
const MAX_ITEM_FILTER = 50;
const MAX_ROWS = 500;
const SOURCES = ['manual', 'receipt'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// Chains named by STORE_RE plus the extra retailers the receipt parser treats as store-only lines.
const EXTRA_CHAINS = '\\bdrakes\\b|\\bspar\\b|\\bfoodland\\b|\\britchies\\b|\\bsupabarn\\b|harris\\s*farm';
const CHAIN_RE_G = new RegExp(`${STORE_RE.source}|${EXTRA_CHAINS}`, 'gi');

function stripChains(s) {
  return String(s).replace(CHAIN_RE_G, ' ');
}

function itemKeyOf(s) {
  return require('./meal-plan-engine').itemKey(s);
}

const SCRIPT_BLOCK_RE = /<\s*(script|style)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
const SCRIPT_OPEN_RE = /<\s*(?:script|style)\b[\s\S]*$/i;
const COMMENT_RE = /<!--[\s\S]*?-->/g;
const COMMENT_OPEN_RE = /<!--[\s\S]*$/;
const TAG_RE = /<\s*\/?\s*[a-zA-Z!?][^>]*>/g;
const TAG_OPEN_RE = /<\s*\/?\s*[a-zA-Z][^>]*$/;

function decodeEntities(s) {
  return s
    .replace(/&#x0*3c;?/gi, '<').replace(/&#x0*3e;?/gi, '>')
    .replace(/&#0*60;?/g, '<').replace(/&#0*62;?/g, '>')
    .replace(/&lt;?/gi, '<').replace(/&gt;?/gi, '>')
    .replace(/&amp;/gi, '&');
}

/** Whole-tag removal: script and style blocks go with their content, other tags keep their inner text. */
function stripTags(input) {
  let s = String(input);
  for (let i = 0; i < 4; i += 1) {
    const before = s;
    s = decodeEntities(s);
    s = s.replace(COMMENT_RE, ' ').replace(SCRIPT_BLOCK_RE, ' ');
    s = s.replace(SCRIPT_OPEN_RE, ' ').replace(COMMENT_OPEN_RE, ' ');
    s = s.replace(TAG_RE, ' ').replace(TAG_OPEN_RE, ' ');
    if (s === before) break;
  }
  return s;
}

const UNIT_MAP = {
  l: 'l', lt: 'l', ltr: 'l', litre: 'l', litres: 'l', liter: 'l', liters: 'l',
  g: 'g', gm: 'g', gms: 'g', gram: 'g', grams: 'g',
  kg: 'kg', kgs: 'kg', kilo: 'kg', kilos: 'kg', kilogram: 'kg', kilograms: 'kg',
  ml: 'ml', mls: 'ml', millilitre: 'ml', millilitres: 'ml', milliliter: 'ml', milliliters: 'ml',
  pk: 'pk', pack: 'pk', packs: 'pk',
  x: 'x',
};
const SIZE_RE = /(?<![a-z0-9.])(\d+(?:\.\d+)?)\s*(kilograms?|kilogram|kilos?|kgs?|grams?|gms?|g|millilitres?|milliliters?|mls?|litres?|liters?|ltr|lt|l|packs?|pk|x)(?![a-z])/gi;

function sizeTokenOf(num, unit) {
  const n = Number(num);
  const u = UNIT_MAP[String(unit).toLowerCase()];
  if (!u || !Number.isFinite(n) || n <= 0) return null;
  return `${n}${u}`;
}

function cleanedLower(name) {
  return stripChains(stripTags(name)).toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Legacy key: sizes are dropped with the digits, so Milk 1L and Milk 2L share one. */
function normaliseItemKey(name) {
  if (typeof name !== 'string') return '';
  const cleaned = cleanedLower(name);
  if (!cleaned) return '';
  return itemKeyOf(cleaned);
}

/** { base, sizes[] }: base has the size and pack tokens removed, sizes keep their order. */
function priceMemoryParts(name) {
  if (typeof name !== 'string') return { base: '', sizes: [] };
  const cleaned = cleanedLower(name);
  if (!cleaned) return { base: '', sizes: [] };
  const sizes = [];
  const rest = cleaned.replace(SIZE_RE, (_m, num, unit) => {
    const t = sizeTokenOf(num, unit);
    if (t) sizes.push(t);
    return t ? ' ' : _m;
  });
  return { base: itemKeyOf(rest.replace(/\s+/g, ' ').trim()), sizes };
}

/** Size-aware key used for stored prices, pantry rows and matching. '' when nothing is left. */
function priceMemoryKey(name) {
  const { base, sizes } = priceMemoryParts(name);
  if (!base) return '';
  return [base, ...sizes].join(' ');
}

/** Same item ignoring size, used only for the single-candidate fallback match. */
function priceMemoryBaseKey(name) {
  return priceMemoryParts(name).base;
}

/** Readable name without chain tokens, control characters or markup. '' when nothing is left. */
function cleanItemName(name) {
  if (typeof name !== 'string') return '';
  let s = stripChains(stripTags(name));
  s = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
  s = stripMarkup(s);
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^[^A-Za-z0-9]+/, '').replace(/[^A-Za-z0-9)%"']+$/, '').trim();
  if (s.length > MAX_NAME) s = s.slice(0, MAX_NAME).trim();
  return s;
}

/** Short fingerprint of a stored list name, so a page can tell its copy of the list still matches the view. */
function nameSig(name) {
  let h = 5381;
  const str = String(name == null ? '' : name);
  for (let i = 0; i < str.length; i += 1) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

function sydneyToday(now) {
  const d = now instanceof Date ? now : new Date();
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
}

function validDate(s) {
  if (typeof s !== 'string') return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return dt.getUTCFullYear() === +m[1] && dt.getUTCMonth() === +m[2] - 1 && dt.getUTCDate() === +m[3];
}

function toCents(v) {
  const n = typeof v === 'number' ? v : NaN;
  if (!Number.isFinite(n) || !(n > 0) || n > 100000) return null;
  const c = Math.round(n * 100);
  return c > 0 ? c : null;
}

function quantityLabel(item) {
  const q = typeof item.quantity === 'number' ? item.quantity : Number(item.quantity);
  const unit = typeof item.unit === 'string' ? item.unit.replace(/[^A-Za-z]/g, '').slice(0, 12).toLowerCase() : '';
  if (!Number.isFinite(q) || !(q > 0) || q > 100000 || !unit) return null;
  return `${Math.round(q * 1000) / 1000} ${unit}`;
}

const MAX_ROWS_PER_KEY = 20;
const MAX_ROWS_PER_USER = 2000;

async function recordReceiptItemPrices(db, { userId, lines, receiptDate } = {}) {
  if (!db || typeof db.query !== 'function') return { stored: 0 };
  if (typeof userId !== 'string' || !UUID_RE.test(userId)) return { stored: 0 };
  const date = validDate(receiptDate) ? receiptDate : sydneyToday();
  const items = normaliseReceiptItems(Array.isArray(lines) ? lines : []).slice(0, MAX_LINES);
  const rows = [];
  const seen = new Set();
  for (const item of items) {
    const name = cleanItemName(item.name);
    if (!name) continue;
    const key = priceMemoryKey(name);
    if (!key) continue;
    const known = item.priceStatus !== 'unknown';
    const price = known ? toCents(item.price) : null;
    // One scan: the same item at the same price on the same day is one row.
    const dupe = `${key}|${price == null ? 'null' : price}|${date}`;
    if (seen.has(dupe)) continue;
    seen.add(dupe);
    rows.push({
      key,
      name,
      price,
      label: quantityLabel(item),
      unit: known ? toCents(item.unitPrice) : null,
    });
  }
  if (!rows.length) return { stored: 0 };
  const params = [];
  const tuples = rows.map((r) => {
    const base = params.length;
    params.push(userId, r.key, r.name, r.price, r.label, r.unit, date);
    return `($${base + 1}::uuid, $${base + 2}::text, $${base + 3}::text, $${base + 4}::integer, $${base + 5}::text, $${base + 6}::integer, $${base + 7}::date)`;
  });
  // Rows already saved for this user, item, day and price (NULL safe) are skipped, so a rescan adds nothing.
  const res = await db.query(
    `INSERT INTO user_item_prices (user_id, item_key, item_name, price_cents, quantity_label, unit_price_cents, receipt_date)
     SELECT v.user_id, v.item_key, v.item_name, v.price_cents, v.quantity_label, v.unit_price_cents, v.receipt_date
       FROM (VALUES ${tuples.join(', ')}) AS v(user_id, item_key, item_name, price_cents, quantity_label, unit_price_cents, receipt_date)
      WHERE NOT EXISTS (
        SELECT 1 FROM user_item_prices e
         WHERE e.user_id = v.user_id AND e.item_key = v.item_key AND e.receipt_date = v.receipt_date
           AND e.price_cents IS NOT DISTINCT FROM v.price_cents)`,
    params
  );
  const stored = res && Number.isFinite(res.rowCount) ? res.rowCount : rows.length;
  await pruneItemPrices(db, userId, rows.map((r) => r.key));
  return { stored };
}

/** Oldest rows go first: at most 20 per item and 2000 per user. Best effort, never throws. */
async function pruneItemPrices(db, userId, keys) {
  try {
    await db.query(
      `DELETE FROM user_item_prices WHERE id IN (
         SELECT id FROM (
           SELECT id, ROW_NUMBER() OVER (PARTITION BY item_key ORDER BY receipt_date DESC, created_at DESC, id DESC) AS rn
             FROM user_item_prices WHERE user_id = $1 AND item_key = ANY($2)
         ) t WHERE t.rn > ${MAX_ROWS_PER_KEY})`,
      [userId, [...new Set(keys)]]
    );
    await db.query(
      `DELETE FROM user_item_prices WHERE id IN (
         SELECT id FROM (
           SELECT id, ROW_NUMBER() OVER (ORDER BY receipt_date DESC, created_at DESC, id DESC) AS rn
             FROM user_item_prices WHERE user_id = $1
         ) t WHERE t.rn > ${MAX_ROWS_PER_USER})`,
      [userId]
    );
  } catch (e) {
    console.warn('[price-memory] prune skipped:', (e && (e.code || e.message)) || 'error');
  }
}

function dateString(v) {
  return typeof v === 'string' && validDate(v) ? v : null;
}

function dateLabel(iso) {
  const m = DATE_RE.exec(iso || '');
  if (!m) return null;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `Scan date: ${+m[3]} ${months[+m[2] - 1]} ${m[1]}`;
}

/**
 * Latest saved price per size-aware key. receipt_date is the day the receipt was scanned,
 * so every row carries scanDate and scanDateLabel (receiptDate stays for older callers).
 */
async function getLatestItemPrices(db, userId, itemNames) {
  const params = [userId];
  let filter = '';
  let wanted = null;
  if (Array.isArray(itemNames)) {
    const keys = [...new Set(itemNames.map(priceMemoryKey).filter(Boolean))].slice(0, MAX_ITEM_FILTER);
    if (!keys.length) return [];
    wanted = new Set(keys);
    // Rows saved before sizes were part of the key sit under the old key; fetch those too, then match on the recomputed key.
    const sqlKeys = new Set(keys);
    for (const n of itemNames.slice(0, MAX_ITEM_FILTER)) {
      const legacy = normaliseItemKey(n);
      if (legacy) sqlKeys.add(legacy);
      const base = priceMemoryBaseKey(n);
      if (base) sqlKeys.add(base);
    }
    params.push([...sqlKeys]);
    filter = ' AND item_key = ANY($2)';
  }
  const r = await db.query(
    `SELECT item_key, item_name, price_cents, to_char(receipt_date, 'YYYY-MM-DD') AS receipt_date, created_at
       FROM user_item_prices
      WHERE user_id = $1${filter}
      ORDER BY receipt_date DESC, created_at DESC, id DESC
      LIMIT ${MAX_ROWS_PER_USER}`,
    params
  );
  const best = new Map();
  for (const row of (r && r.rows) || []) {
    const receiptDate = dateString(row.receipt_date);
    if (!receiptDate) continue;
    const itemName = cleanItemName(String(row.item_name || ''));
    if (!itemName) continue;
    const itemKey = priceMemoryKey(itemName);
    if (!itemKey || (wanted && !wanted.has(itemKey))) continue;
    const cents = row.price_cents == null ? null : Number(row.price_cents);
    const created = row.created_at instanceof Date ? row.created_at.getTime() : Number(row.created_at) || 0;
    const cur = best.get(itemKey);
    if (cur && (cur.receiptDate > receiptDate || (cur.receiptDate === receiptDate && cur.created >= created))) continue;
    best.set(itemKey, {
      created,
      itemKey,
      itemName,
      priceCents: Number.isFinite(cents) && cents > 0 ? cents : null,
      receiptDate,
      scanDate: receiptDate,
      scanDateLabel: dateLabel(receiptDate),
    });
  }
  return [...best.values()]
    .sort((x, y) => (x.itemKey < y.itemKey ? -1 : x.itemKey > y.itemKey ? 1 : 0))
    .slice(0, MAX_ROWS)
    .map(({ created, ...row }) => row);
}

async function getPantryItems(db, userId) {
  const r = await db.query(
    'SELECT item_key, item_name, in_pantry, source, updated_at FROM user_pantry WHERE user_id = $1 ORDER BY item_name LIMIT 1000',
    [userId]
  );
  const byKey = new Map();
  for (const row of (r && r.rows) || []) {
    const itemName = cleanItemName(String(row.item_name || ''));
    if (!itemName) continue;
    const updatedAt = row.updated_at instanceof Date ? row.updated_at.toISOString() : (row.updated_at || null);
    // Old rows were saved under the size-less key; the key is recomputed from the name.
    const item = {
      itemKey: priceMemoryKey(itemName) || String(row.item_key || ''),
      itemName,
      inPantry: !!row.in_pantry,
      source: SOURCES.includes(row.source) ? row.source : 'manual',
      updatedAt,
    };
    const cur = byKey.get(item.itemKey);
    if (!cur || String(updatedAt || '') > String(cur.updatedAt || '')) byKey.set(item.itemKey, item);
  }
  return [...byKey.values()].sort((x, y) => (x.itemName < y.itemName ? -1 : x.itemName > y.itemName ? 1 : 0));
}

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

async function setPantryItem(db, { userId, itemName, inPantry, source } = {}) {
  if (typeof itemName !== 'string') throw badRequest('itemName is required');
  const trimmed = itemName.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_NAME) throw badRequest('itemName must be 1 to 120 characters');
  if (inPantry !== undefined && typeof inPantry !== 'boolean') throw badRequest('inPantry must be true or false');
  const src = source === undefined || source === null ? 'manual' : source;
  if (!SOURCES.includes(src)) throw badRequest('source must be manual or receipt');
  const name = cleanItemName(trimmed);
  const key = priceMemoryKey(name);
  if (!name || !key) throw badRequest('itemName must name a food item');
  const flag = inPantry === undefined ? true : inPantry;
  // Rows saved under the old size-less key that mean this same item are replaced by the upsert below.
  const existing = await db.query('SELECT item_key, item_name FROM user_pantry WHERE user_id = $1 LIMIT 1000', [userId]);
  const legacy = [];
  for (const row of (existing && existing.rows) || []) {
    const k = String(row.item_key || '');
    if (k && k !== key && priceMemoryKey(cleanItemName(String(row.item_name || ''))) === key) legacy.push(k);
  }
  if (legacy.length) await db.query('DELETE FROM user_pantry WHERE user_id = $1 AND item_key = ANY($2)', [userId, legacy]);
  const r = await db.query(
    `INSERT INTO user_pantry (user_id, item_key, item_name, in_pantry, source, updated_at)
     VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (user_id, item_key)
     DO UPDATE SET item_name = EXCLUDED.item_name, in_pantry = EXCLUDED.in_pantry, source = EXCLUDED.source, updated_at = now()
     RETURNING item_key, item_name, in_pantry, source, updated_at`,
    [userId, key, name, flag, src]
  );
  const row = (r && r.rows && r.rows[0]) || { item_key: key, item_name: name, in_pantry: flag, source: src, updated_at: new Date() };
  return {
    itemKey: String(row.item_key),
    itemName: cleanItemName(String(row.item_name)) || name,
    inPantry: !!row.in_pantry,
    source: row.source,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : (row.updated_at || null),
  };
}

const MAX_PANTRY_PER_SCAN = 40;

// FM-114: items from a signed-in receipt scan land in the pantry with source 'receipt'.
// Items with an allergy hit (contains) or an unchecked flag are skipped, as scoredItems does.
async function addReceiptItemsToPantry(db, { userId, items } = {}) {
  if (!db || typeof db.query !== 'function') return { added: 0 };
  if (typeof userId !== 'string' || !UUID_RE.test(userId)) return { added: 0 };
  const seen = new Set();
  const names = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item.name !== 'string') continue;
    if ((Array.isArray(item.contains) && item.contains.length) || item.unchecked) continue;
    const name = cleanItemName(item.name.trim().slice(0, MAX_NAME));
    const key = name ? priceMemoryKey(name) : '';
    if (!name || !key || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
    if (names.length >= MAX_PANTRY_PER_SCAN) break;
  }
  if (!names.length) return { added: 0 };
  // One round-trip: a single multi-row INSERT ... ON CONFLICT for every safe item.
  const keys = [];
  const rows = [];
  for (const n of names) { keys.push(priceMemoryKey(n)); rows.push(n); }
  const r = await db.query(
    `INSERT INTO user_pantry (user_id, item_key, item_name, in_pantry, source, updated_at)
     SELECT $1::uuid, t.item_key, t.item_name, true, 'receipt', now()
     FROM unnest($2::text[], $3::text[]) AS t(item_key, item_name)
     ON CONFLICT (user_id, item_key)
     DO UPDATE SET item_name = EXCLUDED.item_name, in_pantry = true, source = 'receipt', updated_at = now()
     RETURNING item_key`,
    [userId, keys, rows]
  );
  const n = r && Array.isArray(r.rows) ? r.rows.length : rows.length;
  return { added: n };
}

function pantryKeySet(pantryKeys) {
  const out = new Set();
  const add = (v) => {
    if (typeof v === 'string') {
      if (v) out.add(v);
    } else if (v && typeof v === 'object' && typeof v.itemKey === 'string' && v.inPantry !== false && v.in_pantry !== false) {
      if (v.itemKey) out.add(v.itemKey);
    }
  };
  if (pantryKeys instanceof Set || Array.isArray(pantryKeys)) for (const v of pantryKeys) add(v);
  return out;
}

/** Non-destructive: items are kept, in order. Matching items gain inPantry: true. */
function applyPantryToShoppingList(listItems, pantryKeys) {
  const items = Array.isArray(listItems) ? listItems : [];
  const keys = pantryKeySet(pantryKeys);
  if (!keys.size) return { items, inPantryCount: 0 };
  let count = 0;
  const next = items.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const key = priceMemoryKey(typeof item.name === 'string' ? item.name : '');
    if (key && keys.has(key)) {
      count += 1;
      return { ...item, inPantry: true };
    }
    return item;
  });
  return { items: next, inPantryCount: count };
}

// ── HTTP ────────────────────────────────────────────────────────────────────

function noStore(_req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

function auth(req, res, next) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return res.status(401).json({ success: false, error: 'Unauthorised' });
  try {
    if (!process.env.JWT_SECRET) return res.status(500).json({ success: false, error: 'Server configuration error' });
    req.user = require('./session-token').verifySessionToken(h.slice(7), process.env.JWT_SECRET);
  } catch (_) {
    return res.status(401).json({ success: false, error: 'Invalid or expired token' });
  }
  if (typeof req.user.userId !== 'string' || !UUID_RE.test(req.user.userId)) {
    return res.status(401).json({ success: false, error: 'Invalid or expired token' });
  }
  return next();
}

// A valid token for a deleted account is a 401. A lookup error is not.
async function rejectDeleted(req, res, next) {
  let user = null;
  let known = false;
  try { user = await require('../server/storage.js').getUserById(req.user.userId); known = true; } catch (_) {}
  if (known && !user) return res.status(401).json({ success: false, error: 'User not found.' });
  return next();
}

function pool() {
  return require('../server/storage.js').__profileTx.pool;
}

async function ready(_req, _res, next) {
  try { await require('./db-migrate').ensureSchema(); } catch (_) {}
  next();
}

function fail(res, err) {
  if (err && err.status === 400) return res.status(400).json({ success: false, error: err.message });
  console.error('[price-memory] failed:', (err && (err.code || err.message)) || 'error');
  return res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
}

function build() {
  const r = express.Router();
  r.use(noStore);
  r.use(attachApiJsonSanitizer);
  r.use(express.json({ limit: '10kb' }));
  return r;
}

const chain = [auth, rejectDeleted, ready];

const pantryRouter = build();
pantryRouter.get('/', chain, async (req, res) => {
  try {
    res.json({ success: true, items: await getPantryItems(pool(), req.user.userId) });
  } catch (err) { fail(res, err); }
});
async function putPantry(req, res) {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const item = await setPantryItem(pool(), {
      userId: req.user.userId,
      itemName: body.itemName,
      inPantry: body.inPantry,
      source: body.source,
    });
    res.json({ success: true, item });
  } catch (err) { fail(res, err); }
}
pantryRouter.put('/', chain, putPantry);
pantryRouter.post('/', chain, putPantry);

const priceRouter = build();
priceRouter.get('/', chain, async (req, res) => {
  try {
    let names;
    if (typeof req.query.items === 'string' && req.query.items.trim()) {
      names = req.query.items.split(',').map((s) => s.trim()).filter(Boolean);
    }
    res.json({ success: true, prices: await getLatestItemPrices(pool(), req.user.userId, names) });
  } catch (err) { fail(res, err); }
});

// ── Receipt view and weekly spend target ────────────────────────────────────
// Mounted at /api, so middleware is attached per route and never runs for other paths.

const LIST_ID_RE = /^\d{1,18}$/;
const MAX_VIEW_ITEMS = 500;
const MAX_SWAPS = 20;
const SPEND_KEY = 'weeklySpendTargetCents';

function readSettings(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try { const o = JSON.parse(raw); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch (_) { return {}; }
  }
  return typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

async function getStoredTarget(db, userId) {
  const r = await db.query('SELECT settings FROM users WHERE id = $1', [userId]);
  const v = readSettings(r && r.rows && r.rows[0] && r.rows[0].settings)[SPEND_KEY];
  return Number.isInteger(v) && v > 0 && v <= spend().MAX_TARGET_CENTS ? v : null;
}

async function setStoredTarget(db, userId, cents) {
  // One atomic UPDATE so a concurrent write to another settings key is never lost.
  const base = "(CASE WHEN jsonb_typeof(settings) = 'object' THEN settings ELSE '{}'::jsonb END)";
  if (cents == null) {
    await db.query(`UPDATE users SET settings = ${base} - 'weeklySpendTargetCents', updated_at = now() WHERE id = $1`, [userId]);
    return;
  }
  await db.query(
    `UPDATE users SET settings = ${base} || jsonb_build_object('weeklySpendTargetCents', $2::int), updated_at = now() WHERE id = $1`,
    [userId, cents],
  );
}

function spend() {
  return require('./spend-target-swaps');
}

function targetFrom(v) {
  if (v === undefined || v === '') return { given: false, cents: null };
  const n = typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : v;
  if (!Number.isInteger(n) || n <= 0 || n > spend().MAX_TARGET_CENTS) throw badRequest('targetCents must be a whole number of cents above 0 and up to 1000000');
  return { given: true, cents: n };
}

function swapsFrom(v) {
  let arr = v;
  if (typeof v === 'string' && v.trim()) {
    try { arr = JSON.parse(v); } catch (_) { throw badRequest('swaps must be a list'); }
  }
  if (arr === undefined || arr === null || arr === '') return [];
  if (!Array.isArray(arr)) throw badRequest('swaps must be a list');
  return arr.slice(0, MAX_SWAPS)
    .filter((s) => s && typeof s === 'object' && Number.isInteger(s.index) && typeof s.to === 'string')
    .map((s) => ({ index: s.index, to: s.to.slice(0, MAX_NAME) }));
}

function storedItems(raw) {
  let items = raw;
  if (typeof items === 'string') { try { items = JSON.parse(items); } catch (_) { items = []; } }
  return Array.isArray(items) ? items.slice(0, MAX_VIEW_ITEMS) : [];
}

async function buildReceiptView(db, userId, listId, opts) {
  const { neutralise } = require('./store-neutral');
  const sp = spend();
  let row;
  if (listId == null) {
    const r = await db.query('SELECT id, name, items FROM shopping_lists WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [userId]);
    row = r && r.rows && r.rows[0];
  } else {
    if (!LIST_ID_RE.test(String(listId))) return null;
    const r = await db.query('SELECT id, name, items FROM shopping_lists WHERE id = $1 AND user_id = $2', [listId, userId]);
    row = r && r.rows && r.rows[0];
  }
  if (!row && listId != null) return null;
  const [pantry, prices, storedTarget] = await Promise.all([
    getPantryItems(db, userId),
    getLatestItemPrices(db, userId),
    opts.target.given ? Promise.resolve(null) : getStoredTarget(db, userId).catch(() => null),
  ]);
  const inPantryKeys = new Set(pantry.filter((p) => p.inPantry).map((p) => p.itemKey));
  const priced = sp.pricedMap(prices);
  const raw = row ? storedItems(row.items) : [];
  const items = [];
  raw.forEach((it, index) => {
    if (!it || typeof it !== 'object') return;
    const name = typeof it.name === 'string' ? it.name : '';
    const clean = cleanItemName(name);
    if (!clean) return;
    const itemKey = priceMemoryKey(clean);
    const hit = sp.matchPrice(clean, priced);
    items.push({
      index,
      name: clean,
      sig: nameSig(name),
      qty: typeof it.qty === 'string' || typeof it.qty === 'number' ? it.qty : '',
      unit: typeof it.unit === 'string' ? it.unit : '',
      category: typeof it.category === 'string' ? it.category : 'other',
      checked: !!it.checked,
      itemKey,
      inPantry: !!itemKey && inPantryKeys.has(itemKey),
      priceCents: hit ? hit.priceCents : null,
      scanDate: hit ? hit.scanDate : null,
      scanDateLabel: hit ? dateLabel(hit.scanDate) : null,
    });
  });
  const targetCents = opts.target.given ? opts.target.cents : storedTarget;
  const visible = items.filter((i) => !i.inPantry).map((i) => ({ index: i.index, name: cleanItemName(i.name), category: i.category }));
  const swapped = sp.applySwaps(visible, opts.swaps, prices, { pantryKeys: inPantryKeys, listNames: items.map((i) => cleanItemName(i.name)) });
  const result = sp.computeSpendTarget({ items: swapped.items, prices, targetCents, swaps: swapped.applied, pantryKeys: inPantryKeys, listNames: items.map((i) => cleanItemName(i.name)) });
  const swappedTo = new Map(swapped.applied.map((a) => [a.index, a.to]));
  const swappedBy = new Map(swapped.applied.map((a) => [a.index, a]));
  for (const i of items) {
    i.swappedTo = swappedTo.get(i.index) || null;
    const a = swappedBy.get(i.index);
    i.swappedToPriceCents = a ? a.toPriceCents : null;
    i.swappedToScanDate = a ? a.toScanDate : null;
    i.swappedToScanDateLabel = a ? a.toScanDateLabel : null;
  }
  const body = {
    success: true,
    listId: row ? row.id : null,
    items,
    hiddenCount: items.filter((i) => i.inPantry).length,
    pantry,
    prices,
    hasPrices: prices.some((p) => p.priceCents != null),
    appliedSwaps: swapped.applied,
    spend: result,
  };
  return neutralise(body);
}

async function receiptView(req, res) {
  try {
    const src = req.method === 'GET' ? req.query : (req.body && typeof req.body === 'object' ? { ...req.query, ...req.body } : req.query);
    const target = targetFrom(src.targetCents);
    const swaps = swapsFrom(src.swaps);
    const listId = req.params.id !== undefined ? req.params.id : (typeof src.listId === 'string' || typeof src.listId === 'number' ? String(src.listId) : null);
    const body = await buildReceiptView(pool(), req.user.userId, listId, { target, swaps });
    if (!body) return res.status(404).json({ success: false, error: 'Shopping list not found' });
    return res.json(body);
  } catch (err) { return fail(res, err); }
}

const json = express.json({ limit: '10kb' });
const spendRouter = express.Router();
const viewChain = [noStore, attachApiJsonSanitizer, json, auth, rejectDeleted, ready];
spendRouter.get('/shopping-list/:id/receipt-view', viewChain, receiptView);
spendRouter.post('/shopping-list/:id/receipt-view', viewChain, receiptView);
spendRouter.get('/shopping-view', viewChain, receiptView);
spendRouter.get('/spend-target', viewChain, async (req, res) => {
  try {
    res.json({ success: true, targetCents: await getStoredTarget(pool(), req.user.userId) });
  } catch (err) { fail(res, err); }
});
spendRouter.put('/spend-target', viewChain, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    let cents = null;
    if (body.targetCents === null) {
      cents = null;
    } else if (body.targetCents !== undefined) {
      cents = targetFrom(body.targetCents).cents;
    } else if (body.target !== undefined) {
      cents = spend().parseSpendTarget(body.target);
      if (cents == null) throw badRequest('target must be an amount above 0 and up to 10000 with at most 2 decimals');
    } else {
      throw badRequest('targetCents is required (use null to clear)');
    }
    await setStoredTarget(pool(), req.user.userId, cents);
    res.json({ success: true, targetCents: cents });
  } catch (err) { fail(res, err); }
});

module.exports = {
  normaliseItemKey,
  priceMemoryKey,
  nameSig,
  priceMemoryParts,
  priceMemoryBaseKey,
  stripTags,
  dateLabel,
  cleanItemName,
  recordReceiptItemPrices,
  getLatestItemPrices,
  getPantryItems,
  setPantryItem,
  addReceiptItemsToPantry,
  MAX_PANTRY_PER_SCAN,
  applyPantryToShoppingList,
  sydneyToday,
  PRICE_MEMORY_WAIT_MS,
  PANTRY_WRITE_WAIT_MS,
  pantryRouter,
  priceRouter,
  spendRouter,
  buildReceiptView,
  getStoredTarget,
  setStoredTarget,
};
