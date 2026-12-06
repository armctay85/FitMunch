/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA fm-goals-dairy / FM-38c locked tests (owned by Elite QA, Sun 6 Dec 2026; commit unchanged; do not edit, skip, loosen or delete).
 * Brief: /workspace/desk/ops/store-staging/fm-goals-dairy/fm-goals-dairy-brief-2026-12-06.md section 4 (S-A to S-F).
 * Promise: a bare "dairy free" (and "egg free") still returns the same safe set as FM-38b, never the allergen, and never
 * Almond milk, Soy milk or coconut yoghurt on bare dairy free; the default eight lead with already-tagged substitutes
 * (Oat milk in the first eight for dairy), not the meat-first file order. Food-word queries, plain searches, "free" alone
 * (ruling D) and limits stay as on 1e6e88d. No new tags.
 * Allowed code: food-db.js (bare-negation order only) and this file plus its testMatch line.
 */
const express = require('express');
const request = require('supertest');
const foodDb = require('./food-db');
const safety = require('./lib/meal-safety');

const TT = 'Tim Tam (chocolate biscuit)';
const WB = 'Weetbix (2 biscuits+milk)';
const SOY = 'Soy milk';
const ALMOND = 'Almond milk (unsweetened)';
const COCONUT = 'Coconut yoghurt with pea protein (vanilla)';
const OAT = 'Oat milk';
const MEAT_FIRST = ['Chicken breast (raw)', 'Chicken breast (cooked)', 'Chicken thigh (cooked)', 'Chicken mince (raw)', 'Beef mince (lean raw)', 'Beef steak (rump)', 'Lamb chops', 'Pork mince'];
const ok = (info, cond) => { expect(cond ? 'ok' : JSON.stringify(info)).toBe('ok'); };
const names = (rs) => rs.map((r) => r.name);
const S = (q, n = 500) => foodDb.searchFoods(q, n);
const app = express();
app.use('/api/foods', foodDb);
const route = async (qs) => request(app).get('/api/foods/search?' + qs);
const rowOf = (n) => foodDb.FOODS.find((f) => f.name === n);
const nameFlags = (row) => safety.flagsInText(row.name);
const strictFlags = (row) => { const s = new Set(nameFlags(row)); for (const t of row.tags || []) for (const x of safety.flagsInText(t)) s.add(x); return s; };
const EIGHT = ['gluten', 'dairy', 'eggs', 'nuts', 'soy', 'sesame', 'shellfish', 'fish'];
const isBlockedBrand = (n, flags) => (n === TT || n === WB) && flags.some((x) => EIGHT.includes(x));
const expectedBare = (flags) => foodDb.FOODS.filter((r) => { const st = strictFlags(r); return !flags.some((g) => st.has(g)) && !isBlockedBrand(r.name, flags); }).map((r) => r.name);
const sameSet = (a, b) => JSON.stringify([...new Set(a)].sort()) === JSON.stringify([...new Set(b)].sort());
const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Substitute tags already in the data. The fix only reorders; it does not add tags or invent a gluten-free set.
function isSubstitute(row, kind) {
  const tags = (row.tags || []).map((t) => String(t).toLowerCase());
  if (kind === 'dairy') return tags.some((t) => t === 'dairy free' || t === 'vegan');
  if (kind === 'egg') return tags.some((t) => t === 'vegan' || t === 'pea protein' || t === 'plant protein' || t === 'plant-protein');
  return false;
}
function taggedThenUntagged(got, flags, kind) {
  const tagged = [], untagged = [];
  for (const n of got) {
    const r = rowOf(n);
    if (r && isSubstitute(r, kind)) tagged.push(n); else untagged.push(n);
  }
  const want = tagged.concat(untagged);
  return { tagged, untagged, ok: sameList(got, want) && tagged.length > 0 };
}

describe('S-A bare "dairy free": same safe set, no contract-break rows, tagged substitutes lead, Oat milk in the first eight', () => {
  const flags = ['dairy'];
  const forms = ['dairy free', 'dairy-free', 'DAIRY FREE', 'Dairy Free', 'dairy\u2013free', 'dairyfree'];
  for (const q of forms) {
    it(`S-A ${JSON.stringify(q)} is the FM-38b safe set, reordered, with Oat milk in the first eight`, () => {
      const got = names(S(q));
      const first = got.slice(0, 8);
      const leaks = got.filter((n) => { const r = rowOf(n); return !r || [...flags].some((g) => strictFlags(r).has(g)) || isBlockedBrand(n, flags); });
      const banned = got.filter((n) => n === SOY || n === ALMOND || n === COCONUT || n === TT || n === WB);
      const part = taggedThenUntagged(got, flags, 'dairy');
      ok({ q, n: got.length, leaks: leaks.slice(0, 3), banned, first, oatAt: got.indexOf(OAT), tagged: part.tagged, meat: sameList(first, MEAT_FIRST) },
        leaks.length === 0 && banned.length === 0 && sameSet(got, expectedBare(flags)) && got.includes(OAT) && first.includes(OAT) && !sameList(first, MEAT_FIRST) && part.ok && part.tagged.includes(OAT));
    });
  }
});

describe('S-B food-word dairy queries stay exactly as on 1e6e88d (order and membership)', () => {
  it('S-B "dairy free milk" is still Soy milk, Oat milk, Almond milk (unsweetened), in that order', () => {
    for (const q of ['dairy free milk', 'dairy-free milk', 'non-dairy milk']) ok({ q, got: names(S(q)) }, sameList(names(S(q)), [SOY, OAT, ALMOND]));
  });
  it('S-B "dairy free yoghurt" is still the coconut yoghurt row only', () => {
    for (const q of ['dairy free yoghurt', 'dairy-free yoghurt']) ok({ q, got: names(S(q)) }, sameList(names(S(q)), [COCONUT]));
  });
});

describe('S-C bare "egg free": no egg leak, vegan or plant-protein rows lead, not meat-first', () => {
  for (const q of ['egg free', 'egg-free', 'EGG FREE']) {
    it(`S-C ${JSON.stringify(q)} keeps the safe set and leads with tagged substitutes`, () => {
      const flags = ['eggs'];
      const got = names(S(q));
      const first = got.slice(0, 8);
      const leaks = got.filter((n) => { const r = rowOf(n); return !r || strictFlags(r).has('eggs') || isBlockedBrand(n, flags); });
      const part = taggedThenUntagged(got, flags, 'egg');
      ok({ q, n: got.length, leaks: leaks.slice(0, 3), first, tagged: part.tagged.slice(0, 8), meat: sameList(first, MEAT_FIRST) },
        leaks.length === 0 && sameSet(got, expectedBare(flags)) && !sameList(first, MEAT_FIRST) && part.ok && part.tagged.length >= 3 && first.some((n) => part.tagged.includes(n)));
    });
  }
});

describe('S-D "gluten free": still no gluten leak; no new tags; order may stay as today', () => {
  it('S-D "gluten free" and "gluten-free" return no gluten-flagged row, no Oat milk, Seitan, Vegemite, Weetbix or bread, and no Tim Tam', () => {
    for (const q of ['gluten free', 'gluten-free']) {
      const got = names(S(q));
      const leaks = got.filter((n) => { const r = rowOf(n); return !r || strictFlags(r).has('gluten') || isBlockedBrand(n, ['gluten']); });
      const banned = got.filter((n) => n === OAT || n === 'Seitan' || n === 'Vegemite' || n === WB || n === TT || /bread/i.test(n));
      ok({ q, n: got.length, leaks, banned }, leaks.length === 0 && banned.length === 0 && sameSet(got, expectedBare(['gluten'])));
    }
  });
  const TAGS_1E6 = [{"name":"Chicken breast (raw)","tags":["chicken","meat","protein"]},{"name":"Chicken breast (cooked)","tags":["chicken","meat","protein"]},{"name":"Chicken thigh (cooked)","tags":["chicken","meat"]},{"name":"Chicken mince (raw)","tags":["chicken","mince","meat"]},{"name":"Beef mince (lean raw)","tags":["beef","mince","meat"]},{"name":"Beef steak (rump)","tags":["beef","steak","meat"]},{"name":"Lamb chops","tags":["lamb","meat"]},{"name":"Pork mince","tags":["pork","mince","meat"]},{"name":"Salmon fillet","tags":["salmon","fish","seafood"]},{"name":"Tuna in water (canned)","tags":["tuna","fish","canned"]},{"name":"Tuna in springwater","tags":["tuna","fish"]},{"name":"Barramundi fillet","tags":["fish","barramundi","seafood"]},{"name":"Prawns (cooked)","tags":["prawns","seafood"]},{"name":"Eggs (whole)","tags":["eggs","protein"]},{"name":"Egg whites","tags":["eggs","whites","protein"]},{"name":"Whey protein powder","tags":["protein","whey","supplement","shake"]},{"name":"Casein protein powder","tags":["protein","casein","supplement"]},{"name":"Protein bar (Quest style)","tags":["protein","bar","snack"]},{"name":"Firm tofu","tags":["tofu","soy","vegan","protein"]},{"name":"Tempeh","tags":["tempeh","soy","vegan","protein"]},{"name":"Seitan","tags":["seitan","wheat","vegan","protein"]},{"name":"Edamame (cooked)","tags":["edamame","soy","vegan","protein"]},{"name":"Lentils (cooked)","tags":["lentils","legumes","vegan","protein"]},{"name":"Chickpeas (cooked)","tags":["chickpeas","legumes","vegan","protein"]},{"name":"Soy milk","tags":["soy milk","soy","vegan","milk"]},{"name":"Coconut yoghurt with pea protein (vanilla)","tags":["yoghurt","vegan","pea protein"]},{"name":"Greek yoghurt (plain, full fat)","tags":["yoghurt","dairy","greek"]},{"name":"Greek yoghurt (plain, low fat)","tags":["yoghurt","dairy","greek","low fat"]},{"name":"Chobani Greek yoghurt","tags":["yoghurt","chobani","dairy"]},{"name":"Cottage cheese","tags":["cottage","cheese","dairy"]},{"name":"Ricotta","tags":["ricotta","cheese","dairy"]},{"name":"Cheddar cheese","tags":["cheese","cheddar","dairy"]},{"name":"Full cream milk","tags":["milk","dairy"]},{"name":"Skim milk","tags":["milk","skim","dairy"]},{"name":"Protein milk (A2)","tags":["milk","protein","a2"]},{"name":"Oat milk","tags":["oat milk","dairy free"]},{"name":"Almond milk (unsweetened)","tags":["almond","milk","dairy free"]},{"name":"Rolled oats (dry)","tags":["oats","oatmeal","carbs","breakfast"]},{"name":"Oatmeal (cooked)","tags":["oats","porridge","breakfast"]},{"name":"White rice (cooked)","tags":["rice","white","carbs"]},{"name":"Brown rice (cooked)","tags":["rice","brown","carbs"]},{"name":"Pasta (cooked)","tags":["pasta","carbs"]},{"name":"Spaghetti (cooked)","tags":["pasta","spaghetti","carbs"]},{"name":"Quinoa (cooked)","tags":["quinoa","grain","carbs"]},{"name":"Sweet potato (baked)","tags":["sweet potato","carbs","veg"]},{"name":"White potato (boiled)","tags":["potato","carbs","veg"]},{"name":"Sourdough bread","tags":["bread","sourdough","carbs"]},{"name":"Wholegrain bread","tags":["bread","wholegrain","carbs"]},{"name":"White bread","tags":["bread","white","carbs"]},{"name":"Rice cakes (plain)","tags":["rice cakes","snack","carbs"]},{"name":"Banana","tags":["banana","fruit"]},{"name":"Apple","tags":["apple","fruit"]},{"name":"Blueberries","tags":["blueberries","fruit","berries"]},{"name":"Strawberries","tags":["strawberries","fruit","berries"]},{"name":"Mixed berries (frozen)","tags":["berries","frozen","fruit"]},{"name":"Mango","tags":["mango","fruit"]},{"name":"Orange","tags":["orange","fruit"]},{"name":"Avocado","tags":["avocado","fat","fruit"]},{"name":"Broccoli","tags":["broccoli","veg","green"]},{"name":"Spinach","tags":["spinach","veg","green","salad"]},{"name":"Mixed salad leaves","tags":["salad","leaves","veg","green"]},{"name":"Capsicum (red)","tags":["capsicum","pepper","veg"]},{"name":"Tomato","tags":["tomato","veg"]},{"name":"Cucumber","tags":["cucumber","veg"]},{"name":"Zucchini","tags":["zucchini","veg"]},{"name":"Carrot","tags":["carrot","veg"]},{"name":"Kale","tags":["kale","veg","green"]},{"name":"Corn (kernels)","tags":["corn","veg","carbs"]},{"name":"Peanut butter (natural)","tags":["peanut butter","fat","nuts"]},{"name":"Almond butter","tags":["almond butter","fat","nuts"]},{"name":"Almonds","tags":["almonds","nuts","snack"]},{"name":"Cashews","tags":["cashews","nuts","snack"]},{"name":"Olive oil","tags":["olive oil","fat","cooking"]},{"name":"Coconut oil","tags":["coconut oil","fat","cooking"]},{"name":"Chia seeds","tags":["chia","seeds","fibre"]},{"name":"Chicken rice bowl","tags":["bowl","meal","chicken","rice"]},{"name":"Scrambled eggs (2 eggs)","tags":["eggs","scrambled","breakfast"]},{"name":"Overnight oats","tags":["oats","overnight","breakfast"]},{"name":"Protein shake (whey+milk)","tags":["shake","protein","shake","drink"]},{"name":"Chicken stir fry with rice","tags":["stir fry","chicken","rice","meal"]},{"name":"Tuna salad","tags":["tuna","salad","meal"]},{"name":"Egg white omelette","tags":["eggs","omelette","breakfast"]},{"name":"Protein pancakes","tags":["pancakes","protein","breakfast"]},{"name":"Acai bowl","tags":["acai","bowl","breakfast"]},{"name":"Poke bowl (salmon)","tags":["poke","bowl","salmon","meal"]},{"name":"Greek salad with chicken","tags":["salad","chicken","greek","meal"]},{"name":"Subway 6\" Turkey (no sauce)","tags":["subway","turkey","fast food"]},{"name":"Sushi roll (salmon, 6 pcs)","tags":["sushi","salmon","rice","japanese"]},{"name":"Weetbix (2 biscuits+milk)","tags":["weetbix","weet-bix","breakfast","cereal"]},{"name":"Coffee (black, long black)","tags":["coffee","drink"]},{"name":"Coffee with full cream milk","tags":["coffee","flat white","drink"]},{"name":"Orange juice","tags":["juice","orange","drink"]},{"name":"Gatorade","tags":["gatorade","sports drink"]},{"name":"Coconut water","tags":["coconut water","drink","hydration"]},{"name":"Kangaroo mince","tags":["kangaroo","mince","meat"]},{"name":"Eggs raw","tags":["eggs","protein"]},{"name":"Broccoli raw","tags":["broccoli","veg"]},{"name":"Baby carrots","tags":["carrot","veg"]},{"name":"Sweet potato raw","tags":["sweet potato","veg"]},{"name":"Lite milk","tags":["milk","lite","dairy"]},{"name":"Skim milk per 100 mL","tags":["milk","skim","dairy"]},{"name":"Reduced fat milk","tags":["milk","dairy"]},{"name":"Vegemite","tags":["vegemite","spread"]},{"name":"Tim Tam (chocolate biscuit)","tags":["tim tam","timtam","biscuit","chocolate","snack"]}];
  it('S-D no FOODS row gained or lost a tag compared with 1e6e88d (the fix must not invent a gluten-free tag set)', () => {
    const now = foodDb.FOODS.map((f) => [f.name, ...(f.tags || [])]);
    const was = TAGS_1E6.map((f) => [f.name, ...(f.tags || [])]);
    ok({ nowN: now.length, wasN: was.length }, JSON.stringify(now) === JSON.stringify(was));
  });
});

describe('S-E plain searches and "free" alone are unchanged (ruling D: no narrowing)', () => {
  const PLAIN = {
    milk: ['Soy milk', 'Full cream milk', 'Skim milk', 'Protein milk (A2)', 'Oat milk', 'Almond milk (unsweetened)', 'Protein shake (whey+milk)', 'Weetbix (2 biscuits+milk)', 'Coffee with full cream milk', 'Lite milk', 'Skim milk per 100 mL', 'Reduced fat milk'],
    bread: ['Sourdough bread', 'Wholegrain bread', 'White bread'],
    yoghurt: ['Coconut yoghurt with pea protein (vanilla)', 'Greek yoghurt (plain, full fat)', 'Greek yoghurt (plain, low fat)', 'Chobani Greek yoghurt'],
    chicken: ['Chicken breast (raw)', 'Chicken breast (cooked)', 'Chicken thigh (cooked)', 'Chicken mince (raw)', 'Chicken rice bowl', 'Chicken stir fry with rice', 'Greek salad with chicken'],
    'sugar free': ['Oat milk', 'Almond milk (unsweetened)'],
  };
  it('S-E plain "milk", "bread", "yoghurt", "chicken", "sugar free" equal this head\'s existing behaviour', () => {
    for (const q of Object.keys(PLAIN)) ok(q, sameList(names(S(q, 100)), PLAIN[q]));
  });
  it('S-E "free", "no", "without" and "non" alone stay a plain search: "free" still returns Oat milk and Almond milk, never an empty list', () => {
    ok('free', sameList(names(S('free', 100)), [OAT, ALMOND]));
    for (const q of ['no', 'without', 'non']) ok(q, Array.isArray(S(q)));
  });
});

describe('S-F limits on "dairy free" still follow the cap rule and never leak', () => {
  it('S-F limit 1 returns one row, 3 returns three, 0 or -2 or "abc" return the default 8, and none of them is dairy-flagged or a banned plant-dairy row', () => {
    ok('1', S('dairy free', 1).length === 1);
    ok('3', S('dairy free', 3).length === 3);
    for (const l of [0, -2, 'abc', NaN, undefined]) {
      const r = foodDb.searchFoods('dairy free', l);
      const leaks = names(r).filter((n) => { const row = rowOf(n); return !row || strictFlags(row).has('dairy') || n === SOY || n === ALMOND || n === COCONUT; });
      ok({ l, n: r.length, leaks, first: names(r) }, r.length === 8 && leaks.length === 0 && names(r).includes(OAT));
    }
  });
  it('S-F the route default page for "dairy free" is 200, at most 8 rows, includes Oat milk, and has no dairy leak', async () => {
    const res = await route('q=' + encodeURIComponent('dairy free'));
    const got = names(res.body.foods || []);
    const leaks = got.filter((n) => { const r = rowOf(n); return !r || strictFlags(r).has('dairy'); });
    ok({ status: res.status, got, leaks }, res.status === 200 && res.body.success === true && got.length > 0 && got.length <= 8 && got.includes(OAT) && leaks.length === 0 && !sameList(got, MEAT_FIRST));
  });
});
