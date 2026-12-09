/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA FM-38e locked tests (owned by Elite QA, Sun 6 Dec 2026; commit unchanged; do not edit, skip, loosen or delete).
 * Why: PR 267 (FM-38d) was a NO merge (Wilson 2:24pm AEDT, fail 1 on the exclusion class). The FM-38d lock is green on it,
 * but "no milk or eggs", "dairy gluten free", "free of dairy", "neither dairy nor gluten", "no cream" and "no prawns" still
 * return rows that carry the allergen. This lock closes that class. It extends, and depends on, the FM-38d lock
 * test_eqa_fm38d_exclusion_matrix.js (sha256 30428b97cee0673a02dc46b2006efe36b74696bfc220e839c589a2f95f76f533), which must stay
 * green and unchanged beside this file (block E7 checks the sha).
 * Allowed code: food-db.js (the exclusion parser and its helpers only) and this file plus its testMatch line.
 * Blocks run worst first: E1 'or'/'nor' leaks, E2 joiner and 'free of' leaks, E3 synonym leaks, E4 the full matrix,
 * E5 over-block controls, E6 route and signed-in profile parity, E7 regression and parity, E8 the trailing "free" Should.
 *
 * Oracles (the safety layer, never the code under test; the same definitions as the FM-38b, FM-38c and FM-38d locks):
 *   nameFlags(row)   = safety.flagsInText(row.name)
 *   strictFlags(row) = nameFlags + safety.flagsInText(tag) for each tag
 *   bare query       : every returned row is free of the excluded flags (strictFlags, allergens, mayContain, blocked pack rows),
 *                      the list is not empty, and it is exactly the FM-38b safe set for those flags (no "return nothing" cheat)
 *   food-word query  : exactly the plain search for the food word minus rows whose name carries an excluded flag, same order
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const foodDb = require('./food-db');
const safety = require('./lib/meal-safety');

const TT = 'Tim Tam (chocolate biscuit)';
const WB = 'Weetbix (2 biscuits+milk)';
const ok = (info, cond) => { expect(cond ? 'ok' : JSON.stringify(info)).toBe('ok'); };
const names = (rs) => rs.map((r) => r.name);
const S = (q, n = 500) => foodDb.searchFoods(q, n);
const app = express();
app.use('/api/foods', foodDb);
const route = async (qs) => request(app).get('/api/foods/search?' + qs);
const EIGHT = ['gluten', 'dairy', 'eggs', 'nuts', 'soy', 'sesame', 'shellfish', 'fish'];
const rowOf = (n) => foodDb.FOODS.find((f) => f.name === n);
const nameFlags = (row) => safety.flagsInText(row.name);
const strictFlags = (row) => { const s = new Set(nameFlags(row)); for (const t of row.tags || []) for (const x of safety.flagsInText(t)) s.add(x); return s; };
const fieldFlags = (row) => new Set([...(row.allergens || []), ...(row.mayContain || [])]);
const isBlockedBrand = (n, flags) => (n === TT || n === WB) && flags.some((x) => EIGHT.includes(x));
const flaggedBare = (n, flags) => { const r = rowOf(n); if (!r) return true; const s = strictFlags(r), f = fieldFlags(r); return flags.some((x) => s.has(x) || f.has(x)) || isBlockedBrand(n, flags); };
const flaggedWith = (n, flags) => { const r = rowOf(n); if (!r) return true; const s = nameFlags(r), f = fieldFlags(r); return flags.some((x) => s.has(x) || f.has(x)) || isBlockedBrand(n, flags); };
const expectedBare = (flags) => foodDb.FOODS.filter((r) => { const st = strictFlags(r); return !flags.some((g) => st.has(g)) && !isBlockedBrand(r.name, flags); }).map((r) => r.name);
const expectedWith = (food, flags) => names(S(food)).filter((n) => { const r = rowOf(n); return r && !flags.some((g) => nameFlags(r).has(g)) && !isBlockedBrand(n, flags); });
const sameSet = (a, b) => JSON.stringify([...new Set(a)].sort()) === JSON.stringify([...new Set(b)].sort());
const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const uniq = (a) => [...new Set(a)];

function checkBare(q, flags) {
  const got = names(S(q));
  const want = expectedBare(flags);
  const leaks = got.filter((n) => flaggedBare(n, flags));
  ok({ q, flags, n: got.length, want: want.length, nLeaks: leaks.length, leaks: leaks.slice(0, 4), first: got.slice(0, 3) }, want.length > 0 && leaks.length === 0 && got.length > 0 && sameSet(got, want));
}
function checkWith(q, food, flags) {
  const got = names(S(q));
  const want = expectedWith(food, flags);
  const leaks = got.filter((n) => flaggedWith(n, flags));
  ok({ q, food, flags, got: got.slice(0, 4), want: want.slice(0, 4), nLeaks: leaks.length, leaks: leaks.slice(0, 3) }, leaks.length === 0 && sameList(got, want));
}

// Groups the filter knows (food-db.js ALLERGEN_WORD / ALLERGEN_VOCAB). "fish" also covers shellfish (FM-38b contract).
const G = {
  dairy: { w: 'dairy', flags: ['dairy'] }, gluten: { w: 'gluten', flags: ['gluten'] }, nuts: { w: 'nut', flags: ['nuts'] },
  eggs: { w: 'egg', flags: ['eggs'] }, soy: { w: 'soy', flags: ['soy'] }, sesame: { w: 'sesame', flags: ['sesame'] },
  fish: { w: 'fish', flags: ['fish', 'shellfish'] }, shellfish: { w: 'shellfish', flags: ['shellfish'] }, meat: { w: 'meat', flags: ['meat'] },
};
const PAIR_GROUPS = ['dairy', 'gluten', 'nuts', 'eggs', 'soy', 'sesame', 'fish', 'shellfish'];
// Synonyms, frame-only. Every word is one the safety layer already maps to that group (lib/meal-safety flagsInText), and
// the dairy, shellfish and seafood words match tags already in the food file (whey, casein, cheese, milk, yoghurt, prawns, seafood).
const SYN = {
  dairy: ['milk', 'cheese', 'yoghurt', 'yogurt', 'cream', 'whey', 'casein', 'ghee', 'butter', 'ice cream', 'lactose', 'dairies', 'cheeses', 'creams', 'butters', 'milks'],
  shellfish: ['prawn', 'prawns', 'shrimp', 'shrimps', 'crab', 'crabs', 'lobster', 'lobsters'],
  seafood: ['seafood'],
};
const SYN_FLAGS = { dairy: ['dairy'], shellfish: ['shellfish'], seafood: ['shellfish', 'fish'] };
const SINGLE = [
  ['no X', (w) => 'no ' + w], ['X free', (w) => w + ' free'], ['X-free', (w) => w + '-free'], ['free from X', (w) => 'free from ' + w],
  ['free of X', (w) => 'free of ' + w], ['without X', (w) => 'without ' + w], ['mixed case', (w) => 'No ' + w.toUpperCase()], ['extra spaces', (w) => '  free   of   ' + w + '  '],
];
const PAIR = [
  ['A and B free', (a, b) => a + ' and ' + b + ' free'], ['A & B free', (a, b) => a + ' & ' + b + ' free'], ['A, B free', (a, b) => a + ', ' + b + ' free'],
  ['A or B free', (a, b) => a + ' or ' + b + ' free'], ['A/B free', (a, b) => a + '/' + b + ' free'], ['A / B free', (a, b) => a + ' / ' + b + ' free'],
  ['A + B free', (a, b) => a + ' + ' + b + ' free'], ['A plus B free', (a, b) => a + ' plus ' + b + ' free'], ['A B free (space)', (a, b) => a + ' ' + b + ' free'],
  ['no A or B', (a, b) => 'no ' + a + ' or ' + b], ['no A nor B', (a, b) => 'no ' + a + ' nor ' + b], ['without A or B', (a, b) => 'without ' + a + ' or ' + b],
  ['without A nor B', (a, b) => 'without ' + a + ' nor ' + b], ['free from A or B', (a, b) => 'free from ' + a + ' or ' + b], ['free of A and B', (a, b) => 'free of ' + a + ' and ' + b],
  ['free of A or B', (a, b) => 'free of ' + a + ' or ' + b], ['free of A, B', (a, b) => 'free of ' + a + ', ' + b], ['neither A nor B', (a, b) => 'neither ' + a + ' nor ' + b],
  ['no A/B', (a, b) => 'no ' + a + '/' + b], ['no A + B', (a, b) => 'no ' + a + ' + ' + b],
];

describe('E1 MUST 1, worst first: "or" and "nor" lists in both frames exclude every named allergen (the PR 267 leaks)', () => {
  const E1 = [
    ['no milk or eggs', ['dairy', 'eggs']], ['no milk or egg', ['dairy', 'eggs']], ['milk or egg free', ['dairy', 'eggs']], ['dairy or gluten free', ['dairy', 'gluten']],
    ['free from milk or nuts', ['dairy', 'nuts']], ['without dairy or soy', ['dairy', 'soy']], ['without wheat or dairy', ['gluten', 'dairy']], ['no nuts or eggs', ['nuts', 'eggs']],
    ['no dairy nor gluten', ['dairy', 'gluten']], ['without milk nor eggs', ['dairy', 'eggs']], ['gluten or dairy free', ['gluten', 'dairy']], ['egg or nut or soy free', ['eggs', 'nuts', 'soy']],
    ['free from gluten or dairy or eggs', ['gluten', 'dairy', 'eggs']], ['No Milk Or Eggs', ['dairy', 'eggs']], ['NO MILK OR EGGS', ['dairy', 'eggs']],
  ];
  for (const [q, flags] of E1) it('E1 "' + q + '": 0 rows flagged for ' + flags.join('+') + ', not empty, the full safe set', () => checkBare(q, flags));
});

describe('E2 MUST 2: list joiners (comma, "/", " / ", "+", "plus", a bare space, "neither ... nor") and "free of" (the PR 267 leaks)', () => {
  const E2 = [
    ['dairy gluten free', ['dairy', 'gluten']], ['dairy/gluten free', ['dairy', 'gluten']], ['dairy / gluten free', ['dairy', 'gluten']], ['dairy + gluten free', ['dairy', 'gluten']],
    ['dairy plus gluten free', ['dairy', 'gluten']], ['neither dairy nor gluten', ['dairy', 'gluten']], ['neither milk nor eggs', ['dairy', 'eggs']], ['free of dairy', ['dairy']],
    ['free of milk', ['dairy']], ['free of gluten and nuts', ['gluten', 'nuts']], ['free of dairy, gluten and eggs', ['dairy', 'gluten', 'eggs']], ['free of milk or soy', ['dairy', 'soy']],
    ['free of dairy/gluten', ['dairy', 'gluten']], ['dairy, gluten, egg free', ['dairy', 'gluten', 'eggs']], ['gluten dairy egg free', ['gluten', 'dairy', 'eggs']], ['no dairy/gluten', ['dairy', 'gluten']],
    ['Dairy/Gluten Free', ['dairy', 'gluten']], ['dairy + gluten + nut free', ['dairy', 'gluten', 'nuts']],
  ];
  for (const [q, flags] of E2) it('E2 "' + q + '": 0 rows flagged for ' + flags.join('+') + ', not empty, the full safe set', () => checkBare(q, flags));
});

describe('E3 MUST 3: allergen synonyms inside an exclusion frame map to their group (dairy, shellfish, seafood)', () => {
  for (const g of Object.keys(SYN)) for (const w of SYN[g]) for (const [shape, f] of SINGLE) {
    const q = f(w);
    it('E3 ' + g + ' "' + w + '" as ' + shape + ' "' + q.trim() + '": 0 rows flagged for ' + SYN_FLAGS[g].join('+') + ', not empty, the full safe set', () => checkBare(q, SYN_FLAGS[g]));
  }
  const MIX = [
    ['no cream or eggs', ['dairy', 'eggs']], ['whey and soy free', ['dairy', 'soy']], ['free of casein or gluten', ['dairy', 'gluten']], ['no prawns or nuts', ['shellfish', 'nuts']],
    ['prawn & sesame free', ['shellfish', 'sesame']], ['seafood or dairy free', ['shellfish', 'fish', 'dairy']], ['neither butter nor eggs', ['dairy', 'eggs']], ['no ice cream or nuts', ['dairy', 'nuts']],
    ['free from shrimp, crab and lobster', ['shellfish']], ['no ghee/wheat', ['dairy', 'gluten']],
  ];
  for (const [q, flags] of MIX) it('E3 list with synonyms "' + q + '": 0 rows flagged for ' + flags.join('+') + ', not empty, the full safe set', () => checkBare(q, flags));
});

describe('E4 the full matrix: every group the filter knows x every phrase shape, 0 flagged rows and the full safe set', () => {
  for (const g of Object.keys(G)) for (const [shape, f] of SINGLE) {
    const q = f(G[g].w);
    it('E4 single ' + g + ' ' + shape + ' "' + q.trim() + '"', () => checkBare(q, G[g].flags));
  }
  for (const a of PAIR_GROUPS) for (const b of PAIR_GROUPS) {
    if (a === b) continue;
    const flags = uniq([...G[a].flags, ...G[b].flags]);
    for (const [shape, f] of PAIR) {
      const q = f(G[a].w, G[b].w);
      it('E4 pair ' + a + '+' + b + ' ' + shape + ' "' + q + '"', () => checkBare(q, flags));
    }
  }
  const TRI = [
    ['A, B and C free', (a, b, c) => a + ', ' + b + ' and ' + c + ' free'], ['A, B or C free', (a, b, c) => a + ', ' + b + ' or ' + c + ' free'], ['A/B/C free', (a, b, c) => a + '/' + b + '/' + c + ' free'],
    ['A B C free', (a, b, c) => a + ' ' + b + ' ' + c + ' free'], ['no A, B or C', (a, b, c) => 'no ' + a + ', ' + b + ' or ' + c], ['free of A, B and C', (a, b, c) => 'free of ' + a + ', ' + b + ' and ' + c],
    ['neither A nor B nor C', (a, b, c) => 'neither ' + a + ' nor ' + b + ' nor ' + c], ['without A or B or C', (a, b, c) => 'without ' + a + ' or ' + b + ' or ' + c], ['A + B plus C free', (a, b, c) => a + ' + ' + b + ' plus ' + c + ' free'],
  ];
  for (let i = 0; i < PAIR_GROUPS.length; i++) {
    const [a, b, c] = [PAIR_GROUPS[i], PAIR_GROUPS[(i + 1) % 8], PAIR_GROUPS[(i + 3) % 8]];
    const flags = uniq([...G[a].flags, ...G[b].flags, ...G[c].flags]);
    for (const [shape, f] of TRI) {
      const q = f(G[a].w, G[b].w, G[c].w);
      it('E4 triple ' + a + '+' + b + '+' + c + ' ' + shape + ' "' + q + '"', () => checkBare(q, flags));
    }
  }
  const CASE = [
    ['  NO   MILK   OR   EGGS  ', ['dairy', 'eggs']], ['Dairy Gluten Free', ['dairy', 'gluten']], ['FREE OF NUTS AND SOY', ['nuts', 'soy']], ['Neither Dairy Nor Gluten', ['dairy', 'gluten']],
    ['dairy\t/\tgluten free', ['dairy', 'gluten']], ['no cream\nor eggs', ['dairy', 'eggs']], ['  prawn   or   fish   free ', ['shellfish', 'fish']], ['Free Of Whey', ['dairy']],
  ];
  for (const [q, flags] of CASE) it('E4 case and spacing ' + JSON.stringify(q), () => checkBare(q, flags));
  const FOOD = [
    ['no milk or eggs bread', 'bread', ['dairy', 'eggs']], ['dairy or gluten free snack', 'snack', ['dairy', 'gluten']], ['dairy/gluten free rice', 'rice', ['dairy', 'gluten']],
    ['free of nuts or soy protein', 'protein', ['nuts', 'soy']], ['neither dairy nor egg breakfast', 'breakfast', ['dairy', 'eggs']], ['dairy gluten free chicken', 'chicken', ['dairy', 'gluten']],
    ['no cream or eggs breakfast', 'breakfast', ['dairy', 'eggs']], ['prawn or nut free salad', 'salad', ['shellfish', 'nuts']], ['free of whey protein', 'protein', ['dairy']],
    ['dairy plus soy free drink', 'drink', ['dairy', 'soy']], ['no dairy + gluten snack', 'snack', ['dairy', 'gluten']], ['egg nut free bowl', 'bowl', ['eggs', 'nuts']],
  ];
  for (const [q, food, flags] of FOOD) it('E4 trailing food word "' + q + '": exactly plain "' + food + '" minus ' + flags.join('+'), () => checkWith(q, food, flags));
});

describe('E5 no over-block: plain synonym searches stay plain, nut butters are not dairy, the food-word contract holds', () => {
  const F = {"butters":[],"milks":[],"lobsters":[],"dairies":[],"cheeses":[],"creams":[],"crabs":[],"shrimps":[],"cream":["Full cream milk","Coffee with full cream milk"],"whey":["Whey protein powder","Protein shake (whey+milk)"],"casein":["Casein protein powder"],"ghee":[],"butter":["Peanut butter (natural)","Almond butter"],"ice cream":["Full cream milk","White rice (cooked)","Brown rice (cooked)","Rice cakes (plain)","Chicken rice bowl","Chicken stir fry with rice","Sushi roll (salmon, 6 pcs)","Coffee with full cream milk","Orange juice"],"prawn":["Prawns (cooked)"],"prawns":["Prawns (cooked)"],"shrimp":[],"crab":[],"lobster":[],"seafood":["Salmon fillet","Barramundi fillet","Prawns (cooked)"],"milk":["Soy milk","Full cream milk","Skim milk","Protein milk (A2)","Oat milk","Almond milk (unsweetened)","Protein shake (whey+milk)","Weetbix (2 biscuits+milk)","Coffee with full cream milk","Lite milk","Skim milk per 100 mL","Reduced fat milk"],"cheese":["Ricotta","Cottage cheese","Cheddar cheese"],"yoghurt":["Coconut yoghurt with pea protein (vanilla)","Greek yoghurt (plain, full fat)","Greek yoghurt (plain, low fat)","Chobani Greek yoghurt"],"yogurt":[],"lactose":[],"peanut butter":["Peanut butter (natural)","Almond butter"],"almond butter":["Almond butter","Almond milk (unsweetened)","Peanut butter (natural)","Almonds"],"cream cheese":["Cottage cheese","Ricotta","Cheddar cheese","Full cream milk","Coffee with full cream milk"],"sugar free":["Oat milk","Almond milk (unsweetened)"],"fat free milk":["Oat milk","Almond milk (unsweetened)","Reduced fat milk","Soy milk","Greek yoghurt (plain, full fat)","Greek yoghurt (plain, low fat)","Full cream milk","Skim milk","Protein milk (A2)","Avocado","Peanut butter (natural)","Almond butter","Olive oil","Coconut oil","Protein shake (whey+milk)","Weetbix (2 biscuits+milk)","Coffee with full cream milk","Lite milk","Skim milk per 100 mL"],"fat free":["Greek yoghurt (plain, full fat)","Greek yoghurt (plain, low fat)","Oat milk","Almond milk (unsweetened)","Avocado","Peanut butter (natural)","Almond butter","Olive oil","Coconut oil","Reduced fat milk"],"free range eggs":["Eggs (whole)","Egg whites","Oat milk","Almond milk (unsweetened)","Orange","Scrambled eggs (2 eggs)","Egg white omelette","Orange juice","Eggs raw"],"no added sugar":["Quinoa (cooked)","Subway 6\" Turkey (no sauce)"],"gluten free bread":[],"kiwi free":["Oat milk","Almond milk (unsweetened)"],"kiwifruit free":["Oat milk","Almond milk (unsweetened)"],"no kiwifruit":["Quinoa (cooked)","Subway 6\" Turkey (no sauce)"],"kiwifruit":[],"sulphite free":["Oat milk","Almond milk (unsweetened)"],"no sulphites":["Quinoa (cooked)","Subway 6\" Turkey (no sauce)"],"wine":[],"dried apricots":[],"free":["Oat milk","Almond milk (unsweetened)"],"free of":["Firm tofu","Oat milk","Almond milk (unsweetened)","Coffee (black, long black)","Coffee with full cream milk"],"free from":["Oat milk","Almond milk (unsweetened)"],"or":["Orange","Orange juice","Pork mince","Corn (kernels)","Gatorade","Oatmeal (cooked)"],"nor":[],"neither":[],"plus":[],"fish and chips":["Salmon fillet","Tuna in water (canned)","Tuna in springwater","Barramundi fillet"],"salt and pepper":["Capsicum (red)"],"chicken or beef":["Chicken breast (raw)","Chicken breast (cooked)","Chicken thigh (cooked)","Chicken mince (raw)","Beef mince (lean raw)","Beef steak (rump)","Pork mince","Oatmeal (cooked)","Orange","Corn (kernels)","Chicken rice bowl","Chicken stir fry with rice","Greek salad with chicken","Orange juice","Gatorade"],"rice or pasta":["Pork mince","Oatmeal (cooked)","White rice (cooked)","Brown rice (cooked)","Pasta (cooked)","Spaghetti (cooked)","Rice cakes (plain)","Orange","Corn (kernels)","Chicken rice bowl","Chicken stir fry with rice","Sushi roll (salmon, 6 pcs)","Orange juice","Gatorade"],"tuna & rice":["Tuna in water (canned)","Tuna in springwater","White rice (cooked)","Brown rice (cooked)","Rice cakes (plain)","Chicken rice bowl","Chicken stir fry with rice","Tuna salad","Sushi roll (salmon, 6 pcs)"],"milk or eggs":["Pork mince","Eggs (whole)","Egg whites","Soy milk","Full cream milk","Skim milk","Protein milk (A2)","Oat milk","Almond milk (unsweetened)","Oatmeal (cooked)","Orange","Corn (kernels)","Scrambled eggs (2 eggs)","Protein shake (whey+milk)","Egg white omelette","Weetbix (2 biscuits+milk)","Coffee with full cream milk","Orange juice","Gatorade","Eggs raw","Lite milk","Skim milk per 100 mL","Reduced fat milk"],"cream or milk":["Full cream milk","Coffee with full cream milk","Pork mince","Soy milk","Skim milk","Protein milk (A2)","Oat milk","Almond milk (unsweetened)","Oatmeal (cooked)","Orange","Corn (kernels)","Protein shake (whey+milk)","Weetbix (2 biscuits+milk)","Orange juice","Gatorade","Lite milk","Skim milk per 100 mL","Reduced fat milk"],"oat milk":["Oat milk","Soy milk","Full cream milk","Skim milk","Protein milk (A2)","Almond milk (unsweetened)","Rolled oats (dry)","Oatmeal (cooked)","Overnight oats","Protein shake (whey+milk)","Weetbix (2 biscuits+milk)","Coffee with full cream milk","Lite milk","Skim milk per 100 mL","Reduced fat milk"],"almond milk":["Almond milk (unsweetened)","Soy milk","Full cream milk","Skim milk","Protein milk (A2)","Oat milk","Almond butter","Almonds","Protein shake (whey+milk)","Weetbix (2 biscuits+milk)","Coffee with full cream milk","Lite milk","Skim milk per 100 mL","Reduced fat milk"],"no sauce":["Subway 6\" Turkey (no sauce)","Quinoa (cooked)"]};
  for (const q of ['cream', 'whey', 'casein', 'butter', 'ice cream', 'prawns', 'prawn', 'seafood', 'milk', 'cheese', 'yoghurt', 'cream cheese', 'peanut butter', 'almond butter', 'ghee', 'shrimp', 'crab', 'lobster', 'yogurt', 'lactose', 'dairies', 'cheeses', 'creams', 'butters', 'milks', 'crabs', 'shrimps', 'lobsters']) {
    it('E5 plain "' + q + '" returns the same rows in the same order as main 773cca3' + (F[q].length ? ' (not empty)' : ''), () => {
      const got = names(S(q, 100));
      ok({ q, got: got.slice(0, 4), want: F[q].slice(0, 4), n: got.length, wn: F[q].length }, sameList(got, F[q]));
    });
  }
  it('E5 plain "cream", "whey", "prawns" and "butter" still return rows (a synonym applied outside a frame would empty them)', () => {
    const bad = ['cream', 'whey', 'prawns', 'butter'].filter((q) => S(q).length === 0);
    ok(bad, bad.length === 0);
  });
  it('E5 Peanut butter and Almond butter carry no dairy flag (so "no butter" may still return them)', () => {
    const pb = rowOf('Peanut butter (natural)'); const ab = rowOf('Almond butter');
    ok('nut butters', pb && ab && !strictFlags(pb).has('dairy') && !strictFlags(ab).has('dairy'));
  });
  it('E5 "no butter", "butter free", "free of butter" and "no butters" equal the dairy-free safe set (S2/S4 butter and plurals)', () => {
    const want = expectedBare(['dairy']);
    const bad = [];
    for (const q of ['no butter', 'butter free', 'free of butter', 'no butters', 'butters free', 'no dairies', 'dairies free', 'free of dairies', 'no cheeses', 'cheeses free', 'no milks', 'no creams']) {
      const got = names(S(q));
      const leaks = got.filter((n) => flaggedBare(n, ['dairy']));
      if (!(want.length > 0 && leaks.length === 0 && got.length > 0 && sameSet(got, want))) bad.push({ q, n: got.length, nLeaks: leaks.length, leaks: leaks.slice(0, 3) });
    }
    ok(bad, bad.length === 0);
  });
  it('E5 every new dairy synonym phrase equals "dairy free" exactly, in order, at 500 and on the default page (FM-38c order)', () => {
    const want = names(S('dairy free')); const want8 = names(foodDb.searchFoods('dairy free'));
    const bad = [];
    for (const q of ['no cream', 'cream free', 'free of milk', 'no whey', 'casein-free', 'no ghee', 'butter free', 'no ice cream', 'free from cream']) {
      if (!sameList(names(S(q)), want) || !sameList(names(foodDb.searchFoods(q)), want8)) bad.push(q);
    }
    ok(bad, bad.length === 0);
  });
  it('E5 a synonym followed by a canonical "X-free" stays a food word (FM-38b N2 contract): "milk egg-free", "cheese dairy-free", "butter dairy-free", "cream gluten-free", "prawns dairy-free"', () => {
    const bad = [];
    for (const [q, food, flags] of [['milk egg-free', 'milk', ['eggs']], ['cheese dairy-free', 'cheese', ['dairy']], ['butter dairy-free', 'butter', ['dairy']], ['cream gluten-free', 'cream', ['gluten']], ['prawns dairy-free', 'prawns', ['dairy']], ['milk gluten free', 'milk', ['gluten']]]) {
      if (!sameList(names(S(q)), expectedWith(food, flags))) bad.push({ q, got: names(S(q)).slice(0, 3), want: expectedWith(food, flags).slice(0, 3) });
    }
    ok(bad, bad.length === 0);
  });
  it('E5 "no dairy milk", "dairy free cream" and "no gluten prawns" keep the food-word path (plain search minus the allergen)', () => {
    const bad = [];
    for (const [q, food, flags] of [['no dairy milk', 'milk', ['dairy']], ['dairy free cream', 'cream', ['dairy']], ['no gluten prawns', 'prawns', ['gluten']], ['dairy free butter', 'butter', ['dairy']]]) {
      if (!sameList(names(S(q)), expectedWith(food, flags))) bad.push({ q, got: names(S(q)).slice(0, 3) });
    }
    ok(bad, bad.length === 0);
  });
});

describe('E6 the route and the signed-in allergy profile agree on the new phrases', () => {
  const R = [['no milk or eggs', ['dairy', 'eggs']], ['dairy gluten free', ['dairy', 'gluten']], ['free of dairy', ['dairy']], ['neither dairy nor gluten', ['dairy', 'gluten']], ['no cream', ['dairy']], ['no prawns', ['shellfish']], ['dairy/gluten free', ['dairy', 'gluten']], ['seafood free', ['shellfish', 'fish']]];
  for (const [q, flags] of R) it('E6 route "' + q + '": 200, 1 to 8 rows, 0 flagged, old result keys', async () => {
    const res = await route('q=' + encodeURIComponent(q));
    const b = res.body || {}; const got = names(b.foods || []);
    const leaks = got.filter((n) => flaggedBare(n, flags));
    ok({ q, s: res.status, got, leaks }, res.status === 200 && b.success === true && b.query === q && got.length > 0 && got.length <= 8 && leaks.length === 0 && (b.foods || []).every((x) => Object.keys(x).sort().join() === 'calories,carbs,fat,name,per100g,protein,serving,servingG'));
  });
  const P = [['no milk or eggs', ['dairy', 'eggs']], ['dairy gluten free', ['dairy', 'gluten']], ['free of nuts or sesame', ['nuts', 'sesame']], ['no cream', ['dairy']], ['no prawns', ['shellfish']], ['neither soy nor fish', ['soy', 'fish']]];
  for (const [q, al] of P) it('E6 profile ' + al.join('+') + ' : every row "' + q + '" returns passes the meal safety check, not empty', () => {
    const ex = safety.excludedFlags({ allergies: al }); const ct = safety.customTerms({ allergies: al });
    const got = S(q); const bad = [];
    for (const x of got) { const p = safety.mealProblems({ name: x.name, ingredients: [x.name] }, ex, ct); if (p && p.length) bad.push(x.name); }
    ok({ q, n: got.length, bad: bad.slice(0, 4), nBad: bad.length }, got.length > 0 && bad.length === 0);
  });
});

describe('E7 regression: the FM-38d lock stays beside this file unchanged, and plain and non-allergen queries are unchanged from main 773cca3', () => {
  it('E7 test_eqa_fm38d_exclusion_matrix.js is present beside this file with sha256 30428b97 (it must also stay 800/800 green)', () => {
    const p = path.join(__dirname, 'test_eqa_fm38d_exclusion_matrix.js');
    const sha = fs.existsSync(p) ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') : 'missing';
    ok(sha, sha === '30428b97cee0673a02dc46b2006efe36b74696bfc220e839c589a2f95f76f533');
  });
  const F = {"butters":[],"milks":[],"lobsters":[],"dairies":[],"cheeses":[],"creams":[],"crabs":[],"shrimps":[],"cream":["Full cream milk","Coffee with full cream milk"],"whey":["Whey protein powder","Protein shake (whey+milk)"],"casein":["Casein protein powder"],"ghee":[],"butter":["Peanut butter (natural)","Almond butter"],"ice cream":["Full cream milk","White rice (cooked)","Brown rice (cooked)","Rice cakes (plain)","Chicken rice bowl","Chicken stir fry with rice","Sushi roll (salmon, 6 pcs)","Coffee with full cream milk","Orange juice"],"prawn":["Prawns (cooked)"],"prawns":["Prawns (cooked)"],"shrimp":[],"crab":[],"lobster":[],"seafood":["Salmon fillet","Barramundi fillet","Prawns (cooked)"],"milk":["Soy milk","Full cream milk","Skim milk","Protein milk (A2)","Oat milk","Almond milk (unsweetened)","Protein shake (whey+milk)","Weetbix (2 biscuits+milk)","Coffee with full cream milk","Lite milk","Skim milk per 100 mL","Reduced fat milk"],"cheese":["Ricotta","Cottage cheese","Cheddar cheese"],"yoghurt":["Coconut yoghurt with pea protein (vanilla)","Greek yoghurt (plain, full fat)","Greek yoghurt (plain, low fat)","Chobani Greek yoghurt"],"yogurt":[],"lactose":[],"peanut butter":["Peanut butter (natural)","Almond butter"],"almond butter":["Almond butter","Almond milk (unsweetened)","Peanut butter (natural)","Almonds"],"cream cheese":["Cottage cheese","Ricotta","Cheddar cheese","Full cream milk","Coffee with full cream milk"],"sugar free":["Oat milk","Almond milk (unsweetened)"],"fat free milk":["Oat milk","Almond milk (unsweetened)","Reduced fat milk","Soy milk","Greek yoghurt (plain, full fat)","Greek yoghurt (plain, low fat)","Full cream milk","Skim milk","Protein milk (A2)","Avocado","Peanut butter (natural)","Almond butter","Olive oil","Coconut oil","Protein shake (whey+milk)","Weetbix (2 biscuits+milk)","Coffee with full cream milk","Lite milk","Skim milk per 100 mL"],"fat free":["Greek yoghurt (plain, full fat)","Greek yoghurt (plain, low fat)","Oat milk","Almond milk (unsweetened)","Avocado","Peanut butter (natural)","Almond butter","Olive oil","Coconut oil","Reduced fat milk"],"free range eggs":["Eggs (whole)","Egg whites","Oat milk","Almond milk (unsweetened)","Orange","Scrambled eggs (2 eggs)","Egg white omelette","Orange juice","Eggs raw"],"no added sugar":["Quinoa (cooked)","Subway 6\" Turkey (no sauce)"],"gluten free bread":[],"kiwi free":["Oat milk","Almond milk (unsweetened)"],"kiwifruit free":["Oat milk","Almond milk (unsweetened)"],"no kiwifruit":["Quinoa (cooked)","Subway 6\" Turkey (no sauce)"],"kiwifruit":[],"sulphite free":["Oat milk","Almond milk (unsweetened)"],"no sulphites":["Quinoa (cooked)","Subway 6\" Turkey (no sauce)"],"wine":[],"dried apricots":[],"free":["Oat milk","Almond milk (unsweetened)"],"free of":["Firm tofu","Oat milk","Almond milk (unsweetened)","Coffee (black, long black)","Coffee with full cream milk"],"free from":["Oat milk","Almond milk (unsweetened)"],"or":["Orange","Orange juice","Pork mince","Corn (kernels)","Gatorade","Oatmeal (cooked)"],"nor":[],"neither":[],"plus":[],"fish and chips":["Salmon fillet","Tuna in water (canned)","Tuna in springwater","Barramundi fillet"],"salt and pepper":["Capsicum (red)"],"chicken or beef":["Chicken breast (raw)","Chicken breast (cooked)","Chicken thigh (cooked)","Chicken mince (raw)","Beef mince (lean raw)","Beef steak (rump)","Pork mince","Oatmeal (cooked)","Orange","Corn (kernels)","Chicken rice bowl","Chicken stir fry with rice","Greek salad with chicken","Orange juice","Gatorade"],"rice or pasta":["Pork mince","Oatmeal (cooked)","White rice (cooked)","Brown rice (cooked)","Pasta (cooked)","Spaghetti (cooked)","Rice cakes (plain)","Orange","Corn (kernels)","Chicken rice bowl","Chicken stir fry with rice","Sushi roll (salmon, 6 pcs)","Orange juice","Gatorade"],"tuna & rice":["Tuna in water (canned)","Tuna in springwater","White rice (cooked)","Brown rice (cooked)","Rice cakes (plain)","Chicken rice bowl","Chicken stir fry with rice","Tuna salad","Sushi roll (salmon, 6 pcs)"],"milk or eggs":["Pork mince","Eggs (whole)","Egg whites","Soy milk","Full cream milk","Skim milk","Protein milk (A2)","Oat milk","Almond milk (unsweetened)","Oatmeal (cooked)","Orange","Corn (kernels)","Scrambled eggs (2 eggs)","Protein shake (whey+milk)","Egg white omelette","Weetbix (2 biscuits+milk)","Coffee with full cream milk","Orange juice","Gatorade","Eggs raw","Lite milk","Skim milk per 100 mL","Reduced fat milk"],"cream or milk":["Full cream milk","Coffee with full cream milk","Pork mince","Soy milk","Skim milk","Protein milk (A2)","Oat milk","Almond milk (unsweetened)","Oatmeal (cooked)","Orange","Corn (kernels)","Protein shake (whey+milk)","Weetbix (2 biscuits+milk)","Orange juice","Gatorade","Lite milk","Skim milk per 100 mL","Reduced fat milk"],"oat milk":["Oat milk","Soy milk","Full cream milk","Skim milk","Protein milk (A2)","Almond milk (unsweetened)","Rolled oats (dry)","Oatmeal (cooked)","Overnight oats","Protein shake (whey+milk)","Weetbix (2 biscuits+milk)","Coffee with full cream milk","Lite milk","Skim milk per 100 mL","Reduced fat milk"],"almond milk":["Almond milk (unsweetened)","Soy milk","Full cream milk","Skim milk","Protein milk (A2)","Oat milk","Almond butter","Almonds","Protein shake (whey+milk)","Weetbix (2 biscuits+milk)","Coffee with full cream milk","Lite milk","Skim milk per 100 mL","Reduced fat milk"],"no sauce":["Subway 6\" Turkey (no sauce)","Quinoa (cooked)"]};
  for (const q of ['sugar free', 'fat free milk', 'fat free', 'free range eggs', 'no added sugar', 'gluten free bread', 'kiwi free', 'kiwifruit free', 'no kiwifruit', 'kiwifruit', 'sulphite free', 'no sulphites', 'wine', 'dried apricots', 'free', 'free of', 'free from', 'or', 'nor', 'neither', 'plus', 'fish and chips', 'salt and pepper', 'chicken or beef', 'rice or pasta', 'tuna & rice', 'milk or eggs', 'cream or milk', 'oat milk', 'almond milk', 'no sauce']) {
    it('E7 "' + q + '" returns the same rows in the same order as main 773cca3', () => {
      const got = names(S(q, 100));
      ok({ q, got: got.slice(0, 4), want: F[q].slice(0, 4), n: got.length, wn: F[q].length }, sameList(got, F[q]));
    });
  }
  it('E7 "fat free milk" keeps the dairy milks ("fat" is not an allergen), "free range eggs" keeps the egg rows, "gluten free bread" is 0 rows (every bread row carries gluten)', () => {
    const m = names(S('fat free milk')); const e = names(S('free range eggs'));
    ok({ m: m.slice(0, 4), e: e.slice(0, 4) }, m.includes('Full cream milk') && e.includes('Eggs (whole)') && S('gluten free bread').length === 0);
  });
});

describe('E8 SHOULD S2: a trailing "free" after a leading frame does not become the food word (safe set, not 1 row)', () => {
  for (const [q, flags] of [['no dairy and gluten free', ['dairy', 'gluten']], ['without dairy, gluten free', ['dairy', 'gluten']], ['no milk and egg free', ['dairy', 'eggs']], ['free of dairy and nut free', ['dairy', 'nuts']], ['no cream and gluten free', ['dairy', 'gluten']], ['no butter and soy free', ['dairy', 'soy']], ['no dairies and gluten free', ['dairy', 'gluten']]]) {
    it('E8 S2 "' + q + '": the full safe set for ' + flags.join('+') + ', not 1 row', () => checkBare(q, flags));
  }
});
