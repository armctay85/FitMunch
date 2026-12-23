'use strict';

/**
 * Weekly spend target and swap suggestions from the user's own receipt prices.
 *
 * Pure: no database, no pool, no network. Every price comes from the prices array
 * the caller passes in (the user's saved receipt prices). A price that is not
 * there stays unknown. Nothing is guessed, defaulted or read from anywhere else.
 */

const { shoppingCategory } = require('./grocery-aisle');

const MAX_TARGET_CENTS = 10000 * 100;
const MAX_SUGGESTIONS = 5;
const DISCLAIMER = 'Based on prices from your receipts. Check prices when you shop.';

// Same word lists the saved shopping list uses, so categories line up.
const CATEGORIES = {
  meat: ['chicken', 'beef', 'pork', 'turkey', 'lamb', 'fish', 'salmon', 'tuna', 'barramundi', 'prawn', 'shrimp'],
  dairy: ['egg', 'milk', 'yogurt', 'yoghurt', 'cheese', 'ricotta', 'cream', 'butter', 'whey'],
  grains: ['rice', 'oats', 'bread', 'pasta', 'noodle', 'quinoa', 'wheat', 'flour', 'cereal', 'wrap', 'tortilla'],
  vegetables: ['broccoli', 'spinach', 'kale', 'carrot', 'onion', 'garlic', 'tomato', 'capsicum', 'pepper', 'zucchini', 'cucumber', 'lettuce', 'salad', 'asparagus', 'avocado', 'celery', 'potato', 'corn'],
  fruit: ['apple', 'banana', 'orange', 'berry', 'berries', 'grape', 'mango', 'pear', 'strawberry', 'blueberry'],
  pantry: ['oil', 'sauce', 'spice', 'salt', 'vinegar', 'honey', 'syrup', 'sugar', 'protein powder', 'supplement', 'chia', 'peanut', 'almond'],
};

function keys() {
  return require('./price-memory');
}

/** Dollars (number or numeric string) to whole cents. null unless 0 < amount <= 10000 with at most 2 decimals. */
function parseSpendTarget(v) {
  let text;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    text = String(v);
    if (/e/i.test(text)) return null;
  } else if (typeof v === 'string') {
    text = v.trim();
  } else {
    return null;
  }
  if (!/^\d{1,5}(?:\.\d{1,2})?$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  if (!(cents > 0) || cents > MAX_TARGET_CENTS) return null;
  return cents;
}

/** Same word lists as the saved list. 'other' when nothing matches. */
function categoryOfName(name) {
  const aisle = shoppingCategory(String(name || ''));
  if (aisle) return aisle;
  const n = String(name || '').toLowerCase();
  for (const [cat, words] of Object.entries(CATEGORIES)) {
    if (words.some((w) => n.includes(w))) return cat;
  }
  return 'other';
}

function nameOf(v) {
  return typeof v === 'string' ? v : '';
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function pricedMap(prices) {
  const pm = keys();
  const byKey = new Map();
  const list = [];
  for (const p of Array.isArray(prices) ? prices : []) {
    if (!p || typeof p !== 'object') continue;
    const cents = Number(p.priceCents);
    if (!Number.isFinite(cents) || !(cents > 0)) continue;
    const itemName = nameOf(p.itemName);
    const itemKey = nameOf(p.itemKey) || pm.priceMemoryKey(itemName);
    if (!itemName || !itemKey) continue;
    const row = {
      itemKey,
      itemName,
      priceCents: Math.round(cents),
      scanDate: nameOf(p.scanDate) || nameOf(p.receiptDate) || null,
      baseKey: pm.priceMemoryBaseKey(itemName),
    };
    const cur = byKey.get(itemKey);
    if (cur && String(cur.scanDate || '') >= String(row.scanDate || '')) continue;
    byKey.set(itemKey, row);
  }
  for (const row of byKey.values()) list.push(row);
  list.sort((a, b) => cmp(a.itemKey, b.itemKey));
  return { byKey, list };
}

/** The receipt price for one list item, or null. Exact size-aware key first, then one unsized match. */
function matchPrice(name, priced) {
  const pm = keys();
  const parts = pm.priceMemoryParts(name);
  if (!parts.base) return null;
  const key = [parts.base, ...parts.sizes].join(' ');
  const exact = priced.byKey.get(key);
  if (exact) return exact;
  if (parts.sizes.length) return null;
  const same = priced.list.filter((p) => p.baseKey === parts.base);
  return same.length === 1 ? same[0] : null;
}

/**
 * Swaps change the view only. Each is { index, to }. A swap is accepted only if the engine could
 * have suggested it: `to` is in the receipt prices at a lower price than the item's own matched
 * receipt price, in the same category, a different base item, not already on the list (hidden
 * pantry items included) and not in the pantry. Anything else is ignored silently.
 */
function applySwaps(items, swaps, prices, opts) {
  const list = Array.isArray(items) ? items : [];
  const o = opts && typeof opts === 'object' ? opts : {};
  const priced = pricedMap(prices);
  const pm = keys();
  const inPantry = new Set(o.pantryKeys ? Array.from(o.pantryKeys) : []);
  const onList = new Set();
  const listBases = new Set();
  for (const n of [...list.map((it) => (it && it.name)), ...(Array.isArray(o.listNames) ? o.listNames : [])]) {
    const k = pm.priceMemoryKey(nameOf(n));
    if (k) onList.add(k);
    const b = pm.priceMemoryBaseKey(nameOf(n));
    if (b) listBases.add(b);
  }
  const used = new Set();
  const usedTo = new Set();
  const out = list.slice();
  const applied = [];
  for (const s of Array.isArray(swaps) ? swaps : []) {
    if (!s || typeof s !== 'object') continue;
    const index = Number(s.index);
    if (!Number.isInteger(index) || used.has(index)) continue;
    const at = out.findIndex((it) => it && it.index === index);
    if (at < 0 || out[at].swappedFrom) continue;
    const to = priced.byKey.get(pm.priceMemoryKey(nameOf(s.to)));
    if (!to || usedTo.has(to.itemKey)) continue;
    const hit = matchPrice(out[at].name, priced);
    if (!hit || to.priceCents >= hit.priceCents) continue;
    const cat = nameOf(out[at].category).toLowerCase() || categoryOfName(out[at].name);
    if (!cat || cat === 'other' || categoryOfName(to.itemName) !== cat) continue;
    if (to.baseKey === hit.baseKey || onList.has(to.itemKey) || inPantry.has(to.itemKey)) continue;
    if (to.baseKey && listBases.has(to.baseKey)) continue;
    used.add(index);
    usedTo.add(to.itemKey);
    applied.push({
      index,
      from: out[at].name,
      to: to.itemName,
      toPriceCents: to.priceCents,
      toScanDate: to.scanDate,
      toScanDateLabel: pm.dateLabel(to.scanDate),
    });
    out[at] = { ...out[at], name: to.itemName, swappedFrom: out[at].name };
  }
  return { items: out, applied };
}

/**
 * items: active list items [{ index, name, category? }], after pantry hiding and applied swaps.
 * prices: [{ itemKey, itemName, priceCents, receiptDate|scanDate }], the user's latest receipt prices.
 */
function computeSpendTarget({ items, prices, targetCents, swaps, pantryKeys, listNames } = {}) {
  const pm = keys();
  const active = (Array.isArray(items) ? items : []).filter((it) => it && typeof it === 'object' && nameOf(it.name).trim());
  const priced = pricedMap(prices);
  const target = Number.isInteger(targetCents) && targetCents > 0 ? targetCents : null;
  const swappedIdx = new Set((Array.isArray(swaps) ? swaps : []).map((s) => Number(s && s.index)).filter(Number.isInteger));

  let knownTotal = 0;
  const unpricedItems = [];
  const rows = [];
  for (const it of active) {
    const hit = matchPrice(it.name, priced);
    if (hit) {
      knownTotal += hit.priceCents;
      rows.push({ it, hit });
    } else {
      unpricedItems.push(String(it.name).trim());
    }
  }

  const base = {
    targetCents: target,
    knownTotalCents: knownTotal,
    pricedCount: rows.length,
    unpricedItems,
    unpricedCount: unpricedItems.length,
    withinTarget: null,
    overByCents: 0,
    suggestions: [],
    status: 'no_target',
    disclaimer: DISCLAIMER,
  };
  if (target == null) return base;

  base.overByCents = Math.max(0, knownTotal - target);
  if (knownTotal <= target) {
    if (unpricedItems.length) {
      base.status = 'missing_prices';
    } else {
      base.status = 'within_target';
      base.withinTarget = true;
    }
    return base;
  }

  base.withinTarget = false;
  const onList = new Set(active.map((it) => pm.priceMemoryKey(it.name)).filter(Boolean));
  const inPantry = new Set(pantryKeys ? Array.from(pantryKeys) : []);
  const listBases = new Set();
  for (const n of [...active.map((it) => it.name), ...(Array.isArray(listNames) ? listNames : [])]) {
    const b = pm.priceMemoryBaseKey(nameOf(n));
    if (b) listBases.add(b);
  }
  const pairs = [];
  for (const { it, hit } of rows) {
    if (swappedIdx.has(it.index) || it.swappedFrom) continue;
    const cat = nameOf(it.category).toLowerCase() || categoryOfName(it.name);
    if (!cat || cat === 'other') continue;
    for (const cand of priced.list) {
      if (cand.priceCents >= hit.priceCents) continue;
      if (onList.has(cand.itemKey) || inPantry.has(cand.itemKey) || cand.baseKey === hit.baseKey) continue;
      if (cand.baseKey && listBases.has(cand.baseKey)) continue;
      if (categoryOfName(cand.itemName) !== cat) continue;
      pairs.push({ it, hit, cand, reduction: hit.priceCents - cand.priceCents });
    }
  }
  pairs.sort((a, b) => (b.reduction - a.reduction)
    || cmp(a.cand.itemName.toLowerCase(), b.cand.itemName.toLowerCase())
    || cmp(String(a.it.name).toLowerCase(), String(b.it.name).toLowerCase())
    || ((a.it.index || 0) - (b.it.index || 0)));

  const usedItems = new Set();
  const usedCands = new Set();
  let projected = knownTotal;
  const suggestions = [];
  for (const p of pairs) {
    if (suggestions.length >= MAX_SUGGESTIONS || projected <= target) break;
    const slot = p.it.index != null ? `i${p.it.index}` : `n${String(p.it.name).toLowerCase()}`;
    if (usedItems.has(slot) || usedCands.has(p.cand.itemKey)) continue;
    usedItems.add(slot);
    usedCands.add(p.cand.itemKey);
    projected -= p.reduction;
    suggestions.push({
      index: p.it.index != null ? p.it.index : null,
      from: String(p.it.name).trim(),
      fromPriceCents: p.hit.priceCents,
      fromScanDate: p.hit.scanDate,
      fromScanDateLabel: pm.dateLabel(p.hit.scanDate),
      to: p.cand.itemName,
      toPriceCents: p.cand.priceCents,
      toScanDate: p.cand.scanDate,
      toScanDateLabel: pm.dateLabel(p.cand.scanDate),
      reductionCents: p.reduction,
    });
  }
  base.suggestions = suggestions;
  base.status = suggestions.length ? 'swaps_suggested' : 'over_target_no_swaps';
  return base;
}

module.exports = { parseSpendTarget, computeSpendTarget, applySwaps, categoryOfName, pricedMap, matchPrice, MAX_TARGET_CENTS, DISCLAIMER, MAX_SUGGESTIONS };
