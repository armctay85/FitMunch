'use strict';
/**
 * Shared macro grocery-list engine. One list builder for the public tool (and any route that wants it):
 * plan -> combined ingredients -> allergen filter (ALG-R7 matcher) -> already-have filter -> aisle groups.
 * Deterministic. No AI, no network, no prices, no store names.
 */
const { aggregateShoppingList } = require('./meal-plan-engine');
const { aisleFor, AISLE_ORDER } = require('./grocery-aisle');
const allergen = require('./allergen-match');

const MAX_OWNED = 40;
const MAX_OWNED_LEN = 60;

const tokens = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z]+/g, ' ').trim().split(' ').filter(Boolean)
  .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));

/**
 * Whole-phrase pantry match: every word of what you already have must appear, in order and next to each
 * other, inside the list line. "olive oil" removes "Extra virgin olive oil" but not "peanut oil".
 */
function ownedMatches(owned, name) {
  const need = tokens(owned);
  const have = tokens(name);
  if (!need.length || need.length > have.length) return false;
  for (let i = 0; i + need.length <= have.length; i++) {
    if (need.every((w, j) => have[i + j] === w)) return true;
  }
  return false;
}

/** Validates the already-have list. Returns { ok, list } or { ok: false, error }. Empty is a no-op. */
function parseOwned(input) {
  if (input == null || input === '') return { ok: true, list: [] };
  if (!Array.isArray(input)) return { ok: false, error: 'Foods you already have must be a list.' };
  if (input.length > MAX_OWNED) return { ok: false, error: `List up to ${MAX_OWNED} foods you already have.` };
  const list = [];
  for (const o of input) {
    if (typeof o !== 'string') return { ok: false, error: 'Each food you already have must be text.' };
    const t = o.trim().replace(/\s+/g, ' ');
    if (!t) continue;
    if (t.length > MAX_OWNED_LEN) return { ok: false, error: `Keep each food under ${MAX_OWNED_LEN} characters.` };
    list.push(t);
  }
  return { ok: true, list };
}

function fail(message) {
  return Object.assign(new Error(message), { status: 400 });
}

/**
 * @param plan  { days: [...] } from buildPlan
 * @param opts  { excludeOwned: string[], allergies: string[] | string }
 * @returns { aisles: [{ aisle, items: [{ name, qty, meals }] }], itemCount, removedForAllergy: string[], removedOwned: string[] }
 */
function buildList(plan, opts = {}) {
  if (!plan || !Array.isArray(plan.days)) throw fail('Plan required.');
  const owned = parseOwned(opts.excludeOwned);
  if (!owned.ok) throw fail(owned.error);
  const allergies = allergen.parseAllergies(opts.allergies);
  if (!allergies.ok) throw fail(allergies.error);

  const removedForAllergy = [];
  const removedOwned = [];
  const kept = [];
  for (const line of aggregateShoppingList(plan)) {
    if (allergen.itemHasAllergen(line.name, allergies)) { removedForAllergy.push(line.name); continue; }
    if (owned.list.some((o) => ownedMatches(o, line.name))) { removedOwned.push(line.name); continue; }
    kept.push({ name: line.name, qty: line.qty, meals: line.meals, aisle: aisleFor(line.name) });
  }

  const byAisle = new Map();
  for (const it of kept) {
    if (!byAisle.has(it.aisle)) byAisle.set(it.aisle, []);
    byAisle.get(it.aisle).push({ name: it.name, qty: it.qty, meals: it.meals });
  }
  const aisles = [...byAisle.keys()]
    .sort((a, b) => (AISLE_ORDER.indexOf(a) + 1 || 99) - (AISLE_ORDER.indexOf(b) + 1 || 99))
    .map((aisle) => ({ aisle, items: byAisle.get(aisle) }));
  return { aisles, itemCount: kept.length, removedForAllergy, removedOwned };
}

/** Week macro totals from a plan's own day totals. Whole numbers. */
function weekMacros(plan) {
  const t = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  const days = (plan && plan.days) || [];
  for (const d of days) {
    const x = d.dailyTotals || {};
    for (const k of Object.keys(t)) t[k] += Number(x[k]) || 0;
  }
  const n = days.length || 1;
  const week = {}; const perDay = {};
  for (const k of Object.keys(t)) { week[k] = Math.round(t[k]); perDay[k] = Math.round(t[k] / n); }
  return { week, perDay, days: days.length };
}

module.exports = { buildList, weekMacros, ownedMatches, parseOwned, MAX_OWNED, MAX_OWNED_LEN };
