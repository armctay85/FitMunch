'use strict';
/**
 * ALG-R7: one allergen matcher for grocery lines.
 *
 * Wraps the three existing readers (meal-plan-engine typed words, meal-safety group flags and hidden
 * dishes, food-lexicon) behind one seam and adds what they miss on a short grocery line:
 *   - plurals and spelling variants ("groundnut" for peanut, "prawn" for shrimp)
 *   - words run together ("peanutbutter", "almondmeal", "wholewheat", "pea nut butter")
 * It never loosens the existing readers: a line is flagged if ANY of them flags it. Safe lookalikes
 * (eggplant, buckwheat, coconut, nutmeg, butternut) stay unflagged.
 * Nothing here calls an AI or the network.
 */
const engine = require('./meal-plan-engine');
const safety = require('./meal-safety');

const MAX_ALLERGIES = 12;
const MAX_ALLERGY_LEN = 40;

// Spelling and name variants. Keys and values are single lowercase words.
const VARIANTS = Object.freeze({
  peanut: ['groundnut', 'arachis', 'goober'],
  groundnut: ['peanut'],
  shrimp: ['prawn', 'prawns'],
  prawn: ['shrimp'],
  chickpea: ['garbanzo'],
  garbanzo: ['chickpea'],
  eggplant: ['aubergine'],
  aubergine: ['eggplant'],
  sesame: ['benne', 'gingelly', 'tahini'],
  egg: ['albumen', 'albumin', 'ovalbumin'],
  soy: ['soya', 'soybean', 'soyabean'],
  soya: ['soy'],
  wheat: ['durum', 'spelt', 'kamut'],
  almond: ['marzipan'],
  hazelnut: ['filbert', 'cobnut'],
  filbert: ['hazelnut'],
  coriander: ['cilantro'],
  cilantro: ['coriander'],
});

// Words that glue onto an allergen word to name a product made from it.
const TAILS = new Set(['butter', 'meal', 'oil', 'flour', 'milk', 'paste', 'spread', 'sauce', 'powder', 'protein', 'germ', 'bran', 'flakes', 'bread', 'pasta', 'noodle', 'noodles', 'yolk', 'white', 'whites', 'yolks', 'cake', 'cakes', 'cracker', 'crackers', 'chip', 'chips', 'bar', 'bars', 'wrap', 'wraps', 'cream', 'water', 'yoghurt', 'yogurt', 'roll', 'rolls', 'cereal', 'syrup', 'juice', 'starch', 'seed', 'seeds']);
const HEADS = new Set(['whole', 'wholegrain', 'wholemeal', 'raw', 'roasted', 'salted', 'unsalted', 'crushed', 'ground', 'chopped', 'toasted', 'dry', 'free', 'range', 'pasteurised', 'liquid']);
// Joined words that are other foods. A glued match is never made on these.
const NOT_ALLERGEN = new Set(['eggplant', 'eggplants', 'buckwheat', 'coconut', 'coconuts', 'nutmeg', 'butternut', 'doughnut', 'doughnuts', 'chestnut', 'chestnuts', 'walnut', 'walnuts', 'peanut', 'peanuts']);

// Words that name a kind of product, not a food. A declared "oil" or "milk" is left to the typed-word
// reader (which knows plant milks and nut butters); every other declared word matches any line holding it.
const PRODUCT_WORDS = new Set(['milk', 'butter', 'oil', 'flour', 'cream', 'water', 'sauce', 'powder', 'protein', 'bread', 'pasta', 'cake', 'cakes', 'cracker', 'crackers', 'noodle', 'noodles', 'chip', 'chips', 'bar', 'bars', 'wrap', 'wraps', 'flake', 'flakes', 'meal', 'paste', 'spread', 'yoghurt', 'yogurt', 'cereal', 'juice', 'syrup']);
// Words people type around an allergy that name no food.
const FILLER_WORDS = new Set(['allergy', 'allergic', 'allergies', 'intolerance', 'intolerant', 'free', 'tree', 'and', 'the', 'any', 'all', 'with', 'from']);

const words = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z]+/g, ' ').trim().split(' ').filter(Boolean);

function singular(w) {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 3 && w.endsWith('es') && /(?:ch|sh|x|s|o)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/** A single allergy word with its plural and variants, all lowercase and singular where possible. */
function formsOf(term) {
  const base = singular(term);
  const out = new Set([term, base]);
  for (const v of VARIANTS[base] || VARIANTS[term] || []) { out.add(v); out.add(singular(v)); }
  return [...out].filter((w) => w.length >= 3);
}

/**
 * Validates and prepares a typed allergy list.
 * Returns { ok: true, list, terms, flags } or { ok: false, error }. An empty list is fine.
 */
function parseAllergies(input) {
  if (input == null || input === '') return { ok: true, list: [], terms: [], flags: new Set() };
  let raw = input;
  if (typeof raw === 'string') raw = raw.split(/[,;\n]/);
  if (!Array.isArray(raw)) return { ok: false, error: 'Allergies must be a list.' };
  if (raw.length > MAX_ALLERGIES) return { ok: false, error: `List up to ${MAX_ALLERGIES} allergies.` };
  const list = [];
  for (const a of raw) {
    if (typeof a !== 'string') return { ok: false, error: 'Each allergy must be text.' };
    const t = a.trim().replace(/\s+/g, ' ');
    if (!t) continue;
    if (t.length > MAX_ALLERGY_LEN) return { ok: false, error: `Keep each allergy under ${MAX_ALLERGY_LEN} characters.` };
    if (!list.some((x) => x.toLowerCase() === t.toLowerCase())) list.push(t);
  }
  const terms = [];
  for (const a of list) {
    for (const w of words(a)) {
      for (const f of formsOf(w)) if (!terms.includes(f)) terms.push(f);
    }
  }
  const flags = safety.excludedFlags({ allergies: list });
  return { ok: true, list, terms, flags };
}

// True when a run-together token is an allergen word plus a product tail or head.
function glued(token, term) {
  if (NOT_ALLERGEN.has(token) && token !== term) return false;
  if (token.length <= term.length) return false;
  if (token.startsWith(term)) {
    const rest = token.slice(term.length);
    if (TAILS.has(rest) || TAILS.has(singular(rest))) return true;
  }
  if (token.endsWith(term) || token.endsWith(`${term}s`)) {
    const rest = token.slice(0, token.length - (token.endsWith(`${term}s`) ? term.length + 1 : term.length));
    if (HEADS.has(rest)) return true;
  }
  return false;
}

function compoundHit(text, terms) {
  const toks = words(text);
  const cands = new Set(toks);
  // "pea nut butter": also try each pair joined.
  for (let i = 0; i + 1 < toks.length; i++) cands.add(toks[i] + toks[i + 1]);
  for (const c of cands) {
    for (const term of terms) {
      if (term.length < 3) continue;
      if (c === term || c === `${term}s`) {
        // A joined pair that spells the allergen itself ("pea"+"nut") counts; a plain token already did.
        if (!toks.includes(c)) return true;
        continue;
      }
      if (glued(c, term)) return true;
    }
  }
  return false;
}

// A declared allergy word is a whole word on the line ("rice" in "Rice cakes", "coconut" in "Coconut water").
// Lookalikes stay safe because they are different whole words: a "nut" allergy never meets "coconut".
function declaredWordHit(text, terms) {
  const have = new Set();
  for (const w of words(text)) { have.add(w); have.add(singular(w)); }
  for (const term of terms) {
    if (term.length < 3 || PRODUCT_WORDS.has(term) || FILLER_WORDS.has(term)) continue;
    if (have.has(term)) return true;
  }
  return false;
}

/** True when this grocery line may contain one of the parsed allergens. */
function itemHasAllergen(name, parsed) {
  const p = parsed && parsed.terms ? parsed : parseAllergies(parsed);
  if (!p.ok || (!p.terms.length && !(p.flags && p.flags.size))) return false;
  const text = String(name == null ? '' : name);
  if (!text.trim()) return false;
  if (p.flags && p.flags.size) {
    for (const f of safety.flagsInText(text)) if (p.flags.has(f)) return true;
  }
  for (const term of p.terms) if (engine.textHasTypedAllergen(text, term)) return true;
  if (declaredWordHit(text, p.terms)) return true;
  return compoundHit(text, p.terms);
}

const nameOf = (i) => (i && typeof i === 'object' ? i.name ?? i.item : i);

/** Splits grocery lines into safe ones and removed ones. Input lines are strings or { name | item }. */
function groceryItemsSafe(items, allergies) {
  const p = parseAllergies(allergies);
  if (!p.ok) throw Object.assign(new Error(p.error), { status: 400 });
  const kept = [];
  const removed = [];
  for (const it of items || []) (itemHasAllergen(nameOf(it), p) ? removed : kept).push(it);
  return { items: kept, removed };
}

/** Same check, nothing dropped: each object line gets allergen: true or false. For lists a signed-in user edits. */
function markGroceryItems(items, allergies) {
  const p = parseAllergies(allergies);
  if (!p.ok) throw Object.assign(new Error(p.error), { status: 400 });
  return (items || []).map((it) => ({ ...(it && typeof it === 'object' ? it : { name: String(it) }), allergen: itemHasAllergen(nameOf(it), p) }));
}

module.exports = { parseAllergies, itemHasAllergen, groceryItemsSafe, markGroceryItems, formsOf, VARIANTS, MAX_ALLERGIES, MAX_ALLERGY_LEN };
