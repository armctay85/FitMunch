'use strict';

/**
 * Receipt-only price memory and a user pantry. Store neutral.
 *
 * Prices come only from a receipt the user scanned. An unknown price stays
 * NULL. Every price that is stored or returned carries its receipt date.
 * No supermarket chain name is stored or returned. This module owns no pool:
 * every data function takes a queryable with .query(sql, params).
 */

const express = require('express');
const { STORE_RE } = require('./store-neutral');
const { stripMarkup } = require('./strip-markup');
const { normaliseReceiptItems } = require('./receipt-lines');
const { attachApiJsonSanitizer } = require('./sanitize-api-json');

const MAX_NAME = 120;
const PRICE_MEMORY_WAIT_MS = 2500;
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

/** Pantry and price keys match shopping list keys (singularised). '' for blank. */
function normaliseItemKey(name) {
  if (typeof name !== 'string') return '';
  const cleaned = stripChains(name).toLowerCase().replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return itemKeyOf(cleaned);
}

/** Readable name without chain tokens, control characters or markup. '' when nothing is left. */
function cleanItemName(name) {
  if (typeof name !== 'string') return '';
  let s = stripChains(name);
  s = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
  s = stripMarkup(s);
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^[^A-Za-z0-9]+/, '').replace(/[^A-Za-z0-9)%"']+$/, '').trim();
  if (s.length > MAX_NAME) s = s.slice(0, MAX_NAME).trim();
  return s;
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

async function recordReceiptItemPrices(db, { userId, lines, receiptDate } = {}) {
  if (!db || typeof db.query !== 'function') return { stored: 0 };
  if (typeof userId !== 'string' || !UUID_RE.test(userId)) return { stored: 0 };
  const date = validDate(receiptDate) ? receiptDate : sydneyToday();
  const items = normaliseReceiptItems(Array.isArray(lines) ? lines : []).slice(0, MAX_LINES);
  const rows = [];
  for (const item of items) {
    const name = cleanItemName(item.name);
    if (!name) continue;
    const key = normaliseItemKey(name);
    if (!key) continue;
    const known = item.priceStatus !== 'unknown';
    rows.push({
      key,
      name,
      price: known ? toCents(item.price) : null,
      label: quantityLabel(item),
      unit: known ? toCents(item.unitPrice) : null,
    });
  }
  if (!rows.length) return { stored: 0 };
  const params = [];
  const tuples = rows.map((r) => {
    const base = params.length;
    params.push(userId, r.key, r.name, r.price, r.label, r.unit, date);
    return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7})`;
  });
  await db.query(
    `INSERT INTO user_item_prices (user_id, item_key, item_name, price_cents, quantity_label, unit_price_cents, receipt_date) VALUES ${tuples.join(', ')}`,
    params
  );
  return { stored: rows.length };
}

function dateString(v) {
  return typeof v === 'string' && validDate(v) ? v : null;
}

async function getLatestItemPrices(db, userId, itemNames) {
  const params = [userId];
  let filter = '';
  if (Array.isArray(itemNames)) {
    const keys = [...new Set(itemNames.map(normaliseItemKey).filter(Boolean))].slice(0, MAX_ITEM_FILTER);
    if (!keys.length) return [];
    params.push(keys);
    filter = ' AND item_key = ANY($2)';
  }
  const r = await db.query(
    `SELECT DISTINCT ON (item_key) item_key, item_name, price_cents, to_char(receipt_date, 'YYYY-MM-DD') AS receipt_date
       FROM user_item_prices
      WHERE user_id = $1${filter}
      ORDER BY item_key, receipt_date DESC, created_at DESC
      LIMIT ${MAX_ROWS}`,
    params
  );
  const out = [];
  for (const row of (r && r.rows) || []) {
    const receiptDate = dateString(row.receipt_date);
    if (!receiptDate) continue;
    const itemName = cleanItemName(String(row.item_name || ''));
    if (!itemName) continue;
    const cents = row.price_cents == null ? null : Number(row.price_cents);
    out.push({
      itemKey: normaliseItemKey(itemName) || String(row.item_key || ''),
      itemName,
      priceCents: Number.isFinite(cents) && cents > 0 ? cents : null,
      receiptDate,
    });
  }
  return out;
}

async function getPantryItems(db, userId) {
  const r = await db.query(
    'SELECT item_key, item_name, in_pantry, source, updated_at FROM user_pantry WHERE user_id = $1 ORDER BY item_name LIMIT 1000',
    [userId]
  );
  const out = [];
  for (const row of (r && r.rows) || []) {
    const itemName = cleanItemName(String(row.item_name || ''));
    if (!itemName) continue;
    out.push({
      itemKey: String(row.item_key || ''),
      itemName,
      inPantry: !!row.in_pantry,
      source: SOURCES.includes(row.source) ? row.source : 'manual',
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : (row.updated_at || null),
    });
  }
  return out;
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
  const key = normaliseItemKey(name);
  if (!name || !key) throw badRequest('itemName must name a food item');
  const flag = inPantry === undefined ? true : inPantry;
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
    const key = normaliseItemKey(typeof item.name === 'string' ? item.name : '');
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

module.exports = {
  normaliseItemKey,
  cleanItemName,
  recordReceiptItemPrices,
  getLatestItemPrices,
  getPantryItems,
  setPantryItem,
  applyPantryToShoppingList,
  sydneyToday,
  PRICE_MEMORY_WAIT_MS,
  pantryRouter,
  priceRouter,
};
