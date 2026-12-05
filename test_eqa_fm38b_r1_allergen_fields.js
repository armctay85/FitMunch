/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA FM-38b RULING file R1 (owned by Elite QA, Sat 5 Dec 2026; commit unchanged; do not edit, skip, loosen or delete).
 * Every food row carries its allergen data as plain fields in food-db.js (code only, no database, no migration, no prod write),
 * each with a cited source. A row with a missing field is a fail, never "safe".
 * Fields on every row of FOODS (the response shape of /search does not change):
 *   allergens:    array of flags the row CONTAINS, from: gluten, dairy, nuts, eggs, soy, sesame, shellfish, fish, meat. Always a superset of safety.flagsInText(row.name).
 *   mayContain:   array of flags the row MAY carry as traces (can be empty). Tim Tam and Weetbix must cover every one of the eight allergy groups between allergens and mayContain.
 *   allergenSrc:  non-empty string naming where the flags come from: AFCD, FDC, the pack label, FSANZ PEAL label terms, or lib/meal-safety.
 * The fields may be written by hand or filled in when the module first searches or loads (the lock searches once before reading them).
 * Add this file's testMatch line only if Ops Lead / Wilson adopt ruling R1 (README-lock.md and the EQA section of the brief).
 */
const foodDb = require('./food-db');
const safety = require('./lib/meal-safety');

const ok = (info, cond) => { expect(cond ? 'ok' : JSON.stringify(info)).toBe('ok'); };
const VOCAB = ['gluten', 'dairy', 'nuts', 'eggs', 'soy', 'sesame', 'shellfish', 'fish', 'meat'];
const EIGHT = ['gluten', 'dairy', 'eggs', 'nuts', 'soy', 'sesame', 'shellfish', 'fish'];
const TT = 'Tim Tam (chocolate biscuit)';
const WB = 'Weetbix (2 biscuits+milk)';
const row = (n) => foodDb.FOODS.find((f) => f.name === n);
foodDb.searchFoods('dairy free milk'); // lets a lazily filled field exist before it is read
const SRC_OK = /AFCD|FDC|label|PEAL|meal-safety/i;

describe('R1 every food row carries allergen fields with a source (a missing field is a fail, not safe)', () => {
  it('R1a allergens is an array of known flags on every row, never missing, no duplicates', () => {
    const bad = foodDb.FOODS.filter((f) => !Array.isArray(f.allergens) || f.allergens.some((x) => !VOCAB.includes(x)) || new Set(f.allergens).size !== f.allergens.length).map((f) => f.name);
    ok(bad.slice(0, 6), bad.length === 0 && foodDb.FOODS.length > 100);
  });
  it('R1b mayContain is an array of known flags on every row (empty is allowed, missing is not)', () => {
    const bad = foodDb.FOODS.filter((f) => !Array.isArray(f.mayContain) || f.mayContain.some((x) => !VOCAB.includes(x))).map((f) => f.name);
    ok(bad.slice(0, 6), bad.length === 0);
  });
  it('R1c allergenSrc is a string naming AFCD, FDC, the label, FSANZ PEAL terms or lib/meal-safety on every row', () => {
    const bad = foodDb.FOODS.filter((f) => typeof f.allergenSrc !== 'string' || f.allergenSrc.length < 12 || !SRC_OK.test(f.allergenSrc)).map((f) => f.name);
    ok(bad.slice(0, 6), bad.length === 0);
  });
  it('R1d a row never carries fewer flags than the safety layer finds in its name (no drift from the safety layer)', () => {
    const bad = foodDb.FOODS.filter((f) => [...safety.flagsInText(f.name)].some((x) => !(f.allergens || []).includes(x))).map((f) => f.name);
    ok(bad.slice(0, 6), bad.length === 0);
  });
  it('R1e rows that cite their own source (AFCD id, FDC id or label) keep that citation inside allergenSrc', () => {
    const bad = foodDb.FOODS.filter((f) => f.src && !(f.allergenSrc || '').includes(String(f.afcd || (f.src.match(/FDC\s?\d+/) || [''])[0] || f.src.slice(0, 12)))).map((f) => f.name);
    ok(bad.slice(0, 6), bad.length === 0);
  });
});

describe('R1 the plant rows are marked dairy free with a cited label, and the two packaged brand rows are marked for every group', () => {
  it('R1f Coconut yoghurt, Soy milk and Almond milk do not list dairy, and cite an AFCD id, an FDC id or the pack label claim (not only the generic PEAL word list)', () => {
    for (const n of ['Coconut yoghurt with pea protein (vanilla)', 'Soy milk', 'Almond milk (unsweetened)']) {
      const r = row(n) || {};
      ok({ n, a: r.allergens }, Array.isArray(r.allergens) && !r.allergens.includes('dairy') && /AFCD|FDC|pack label|label claim/i.test(r.allergenSrc || ''));
    }
    ok('soy', (row('Soy milk') || {}).allergens.includes('soy'));
    ok('almond', (row('Almond milk (unsweetened)') || {}).allergens.includes('nuts'));
  });
  it('R1g cow milk, cheese and Greek yoghurt list dairy; eggs list eggs; bread lists gluten; peanut butter lists nuts; tofu lists soy; prawns list shellfish', () => {
    const want = [['Full cream milk', 'dairy'], ['Cheddar cheese', 'dairy'], ['Greek yoghurt (plain, full fat)', 'dairy'], ['Eggs (whole)', 'eggs'], ['Sourdough bread', 'gluten'], ['Peanut butter (natural)', 'nuts'], ['Firm tofu', 'soy'], ['Prawns (cooked)', 'shellfish'], ['Salmon fillet', 'fish']];
    const bad = want.filter(([n, g]) => !((row(n) || {}).allergens || []).includes(g));
    ok(bad, bad.length === 0);
  });
  it('R1h Tim Tam lists gluten, dairy and soy, Weetbix lists gluten and dairy, and between allergens and mayContain each covers all eight allergy groups', () => {
    for (const n of [TT, WB]) {
      const r = row(n) || {};
      const all = new Set([...(r.allergens || []), ...(r.mayContain || [])]);
      ok({ n, a: r.allergens, m: r.mayContain }, EIGHT.every((g) => all.has(g)) && /AFCD|label/i.test(r.allergenSrc || ''));
    }
    ok('tt', ['gluten', 'dairy', 'soy'].every((g) => ((row(TT) || {}).allergens || []).includes(g)));
    ok('wb', ['gluten', 'dairy'].every((g) => ((row(WB) || {}).allergens || []).includes(g)));
  });
  it('R1i the fields are stable: searching many times changes no row', () => {
    const before = JSON.stringify(foodDb.FOODS);
    for (const q of ['dairy free', 'gluten free bread', 'no nuts', 'milk', 'chicken', 'weet-bix', 'tim tam', 'without soy']) foodDb.searchFoods(q, 50);
    ok('stable', JSON.stringify(foodDb.FOODS) === before);
  });
  it('R1j the response carries none of the new fields', () => {
    for (const x of foodDb.searchFoods('dairy free milk', 5).concat(foodDb.searchFoods('milk', 5))) ok(Object.keys(x), !('allergens' in x) && !('mayContain' in x) && !('allergenSrc' in x));
  });
});
