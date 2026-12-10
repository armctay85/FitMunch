/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA FM-38d locked tests (owned by Elite QA, Sun 6 Dec 2026; commit unchanged; do not edit, skip, loosen or delete).
 * Brief: /workspace/desk/ops/store-staging/fm-38d/fm-38d-allergen-phrase-brief-2026-12-06.md. Base: main 773cca3e (post PR 265).
 * Promise: any exclusion phrase ("no X", "X free", "X-free", "free from X", "without X", and lists of several allergens joined by
 * "and", "&" or commas, any order) returns 0 rows flagged for X, for every allergen group the FM-38b filter knows, with the
 * synonyms the safety layer already maps (milk, lactose, cheese, yoghurt -> dairy; wheat -> gluten; peanut(s) -> nuts; soya -> soy).
 * It never comes back empty when safe rows exist, bare "dairy free" keeps the FM-38b 80-row set with Oat milk in the first eight
 * (FM-38c), and plain searches do not change.
 * Allowed code: food-db.js (the exclusion parser only) and this file plus its testMatch line.
 *
 * Oracles (the safety layer, never the code under test; same definitions as the FM-38b and FM-38c locks):
 *   nameFlags(row)   = safety.flagsInText(row.name)
 *   strictFlags(row) = nameFlags + safety.flagsInText(tag) for each tag
 *   flagged for a bare query = strictFlags, row.allergens, row.mayContain, or a blocked pack row (Tim Tam, Weetbix)
 *   flagged for a query with a food word = nameFlags, row.allergens, row.mayContain, or a blocked pack row (FM-38b N2 rule)
 */
const express = require('express');
const request = require('supertest');
const foodDb = require('./food-db');
const safety = require('./lib/meal-safety');

const TT = 'Tim Tam (chocolate biscuit)';
const WB = 'Weetbix (2 biscuits+milk)';
const OAT = 'Oat milk';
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

// Allergen group -> the words a customer types for it. Synonyms only where the safety layer already maps the word to the group
// (flagsInText('milk'|'cheese'|'yoghurt'|'lactose') has dairy, 'wheat' has gluten, 'peanut' has nuts, 'soya' has soy).
const GROUPS = {
  dairy: { flags: ['dairy'], canon: 'dairy', words: ['dairy', 'milk', 'lactose', 'cheese', 'yoghurt'] },
  gluten: { flags: ['gluten'], canon: 'gluten', words: ['gluten', 'wheat'] },
  nuts: { flags: ['nuts'], canon: 'nut', words: ['nut', 'nuts', 'peanut', 'peanuts'] },
  eggs: { flags: ['eggs'], canon: 'egg', words: ['egg', 'eggs'] },
  soy: { flags: ['soy'], canon: 'soy', words: ['soy', 'soya'] },
  sesame: { flags: ['sesame'], canon: 'sesame', words: ['sesame'] },
  fish: { flags: ['fish', 'shellfish'], canon: 'fish', words: ['fish'] },
  shellfish: { flags: ['shellfish'], canon: 'shellfish', words: ['shellfish'] },
  meat: { flags: ['meat'], canon: 'meat', words: ['meat'] },
};
const SINGLE_FORMS = [(w) => 'no ' + w, (w) => w + ' free', (w) => w + '-free', (w) => 'free from ' + w, (w) => 'without ' + w, (w) => 'Free From ' + w[0].toUpperCase() + w.slice(1), (w) => w.toUpperCase() + '-FREE'];
const PAIR_FORMS = [
  (a, b) => a + ' and ' + b + ' free', (a, b) => a + ' & ' + b + ' free', (a, b) => a + ', ' + b + ' free', (a, b) => a + '-free and ' + b + '-free',
  (a, b) => a + ' free & ' + b + ' free', (a, b) => 'no ' + a + ' and ' + b, (a, b) => 'no ' + a + ' and no ' + b, (a, b) => 'free from ' + a + ' and ' + b,
  (a, b) => 'without ' + a + ', ' + b, (a, b) => a + ' and ' + b + '-free',
];
const MAIN = ['dairy', 'gluten', 'nuts', 'eggs', 'soy', 'sesame', 'fish', 'shellfish'];

function checkBare(q, flags) {
  const got = names(S(q));
  const want = expectedBare(flags);
  const leaks = got.filter((n) => flaggedBare(n, flags));
  ok({ q, flags, n: got.length, want: want.length, leaks: leaks.slice(0, 4), nLeaks: leaks.length, first: got.slice(0, 3) }, leaks.length === 0 && got.length > 0 && sameSet(got, want));
}
function checkWith(q, food, flags) {
  const got = names(S(q));
  const want = expectedWith(food, flags);
  const leaks = got.filter((n) => flaggedWith(n, flags));
  ok({ q, food, flags, got: got.slice(0, 4), want: want.slice(0, 4), nLeaks: leaks.length, leaks: leaks.slice(0, 3) }, leaks.length === 0 && sameList(got, want));
}

describe('C0 controls: exclusion phrases that are clean on 773cca3 stay clean (0 flagged, full FM-38b safe set)', () => {
  const C0 = [
    ['dairy free', ['dairy']], ['Dairy-Free', ['dairy']], ['no dairy', ['dairy']], ['without dairy', ['dairy']], ['lactose free', ['dairy']], ['nondairy', ['dairy']], ['non-dairy', ['dairy']],
    ['gluten free', ['gluten']], ['gluten-free', ['gluten']], ['no gluten', ['gluten']], ['wheat free', ['gluten']], ['nut free', ['nuts']], ['no nuts', ['nuts']],
    ['egg free', ['eggs']], ['no egg', ['eggs']], ['soy free', ['soy']], ['sesame free', ['sesame']], ['fish free', ['fish', 'shellfish']], ['shellfish free', ['shellfish']],
    ['dairy free egg free', ['dairy', 'eggs']], ['gluten free dairy free', ['gluten', 'dairy']], ['no gluten no dairy', ['gluten', 'dairy']], ['dairy-free gluten-free', ['gluten', 'dairy']],
    ['gluten free, dairy free', ['gluten', 'dairy']], ['no nuts soy free', ['nuts', 'soy']],
  ];
  for (const [q, flags] of C0) it('C0 control "' + q + '": 0 rows flagged for ' + flags.join('+') + ', not empty, the full safe set', () => checkBare(q, flags));
  it('C0 control food-word path: "dairy free milk", "non-dairy milk", "dairy free yoghurt" are the plain search minus dairy, same order', () => {
    checkWith('dairy free milk', 'milk', ['dairy']); checkWith('non-dairy milk', 'milk', ['dairy']); checkWith('dairy free yoghurt', 'yoghurt', ['dairy']);
  });
});

describe('M1 single exclusion phrases: every allergen word and synonym in every form returns 0 flagged rows and the full safe set', () => {
  for (const g of Object.keys(GROUPS)) {
    for (const w of GROUPS[g].words) {
      for (const f of SINGLE_FORMS) {
        const q = f(w);
        it('M1 ' + g + ' "' + q + '": 0 rows flagged for ' + g + ', not empty, the full safe set', () => checkBare(q, GROUPS[g].flags));
      }
    }
  }
});

describe('M2 two allergens joined by "and", "&", commas and mixed forms, both orders: 0 rows flagged for either', () => {
  for (const a of MAIN) for (const b of MAIN) {
    if (a === b) continue;
    const flags = [...new Set([...GROUPS[a].flags, ...GROUPS[b].flags])];
    for (const f of PAIR_FORMS) {
      const q = f(GROUPS[a].canon, GROUPS[b].canon);
      it('M2 ' + a + '+' + b + ' "' + q + '": 0 rows flagged for ' + a + ' or ' + b + ', not empty, the full safe set', () => checkBare(q, flags));
    }
  }
});

describe('M3 three or more allergens, synonyms inside lists, and the named live leaks', () => {
  const M3 = [
    ['dairy, gluten and egg free', ['dairy', 'gluten', 'eggs']], ['dairy, gluten & egg free', ['dairy', 'gluten', 'eggs']], ['gluten, dairy, egg, nut and soy free', ['gluten', 'dairy', 'eggs', 'nuts', 'soy']],
    ['free from dairy, gluten and nuts', ['dairy', 'gluten', 'nuts']], ['without milk, wheat and eggs', ['dairy', 'gluten', 'eggs']], ['no dairy, no gluten and no nuts', ['dairy', 'gluten', 'nuts']],
    ['egg & nut & sesame free', ['eggs', 'nuts', 'sesame']], ['nut and egg free', ['nuts', 'eggs']], ['milk and wheat free', ['dairy', 'gluten']], ['milk & wheat free', ['dairy', 'gluten']],
    ['no milk and eggs', ['dairy', 'eggs']], ['lactose & gluten free', ['dairy', 'gluten']], ['free from milk and peanuts', ['dairy', 'nuts']], ['no cheese and no wheat', ['dairy', 'gluten']],
    ['cheese, egg free', ['dairy', 'eggs']], ['yoghurt and soy free', ['dairy', 'soy']], ['free from milk', ['dairy']], ['gluten and dairy free', ['gluten', 'dairy']],
    ['dairy-free and egg-free', ['dairy', 'eggs']], ['Dairy & Gluten Free', ['dairy', 'gluten']], ['DAIRY, GLUTEN FREE', ['dairy', 'gluten']], ['free from tree nuts and dairy', ['nuts', 'dairy']],
    ['fish and shellfish free', ['fish', 'shellfish']], ['no meat and dairy', ['meat', 'dairy']],
  ];
  for (const [q, flags] of M3) it('M3 "' + q + '": 0 rows flagged for ' + flags.join('+') + ', not empty, the full safe set', () => checkBare(q, flags));
});

describe('M4 lists with a food word: the plain search for that word minus every listed allergen (FM-38b N2 rule, name flags)', () => {
  const M4 = [
    ['dairy and gluten free milk', 'milk', ['dairy', 'gluten']], ['dairy & soy free milk', 'milk', ['dairy', 'soy']], ['nut, soy free milk', 'milk', ['nuts', 'soy']],
    ['yoghurt free from dairy', 'yoghurt', ['dairy']], ['snack free from nuts', 'snack', ['nuts']], ['no dairy and egg breakfast', 'breakfast', ['dairy', 'eggs']],
    ['gluten and dairy free snack', 'snack', ['gluten', 'dairy']], ['protein without dairy and soy', 'protein', ['dairy', 'soy']],
  ];
  for (const [q, food, flags] of M4) it('M4 "' + q + '": 0 rows flagged for ' + flags.join('+') + ', exactly plain "' + food + '" minus those rows', () => checkWith(q, food, flags));
});

describe('G no over-block and no FM-38c conflict', () => {
  it('G1 bare "dairy free" keeps the FM-38b 80-row safe set, and the default page holds Oat milk in the first eight with 0 dairy rows', () => {
    const all = names(S('dairy free')); const p8 = names(foodDb.searchFoods('dairy free'));
    ok({ n: all.length, p8 }, all.length === 80 && sameSet(all, expectedBare(['dairy'])) && p8.length === 8 && p8.includes(OAT) && p8.every((n) => !flaggedBare(n, ['dairy'])));
  });
  it('G2 every dairy synonym phrase ("no milk", "milk free", "milk-free", "free from milk", "free from dairy", "without milk", "no cheese", "cheese free", "no yoghurt") equals "dairy free" exactly, in order, at 500 and on the default page', () => {
    const want = names(S('dairy free')); const want8 = names(foodDb.searchFoods('dairy free'));
    const bad = [];
    for (const q of ['no milk', 'milk free', 'milk-free', 'free from milk', 'free from dairy', 'without milk', 'no cheese', 'cheese free', 'no yoghurt', 'no lactose', 'free from lactose']) {
      const got = names(S(q)); const got8 = names(foodDb.searchFoods(q));
      if (!sameList(got, want) || !sameList(got8, want8)) bad.push({ q, got8 });
    }
    ok(bad.slice(0, 4), bad.length === 0);
  });
  it('G3 synonyms for other groups equal their canonical phrase exactly ("wheat free" = "gluten free", "free from wheat" = "gluten free", "no peanuts" = "nut free", "soya free" = "soy free")', () => {
    const bad = [];
    for (const [q, c] of [['wheat free', 'gluten free'], ['free from wheat', 'gluten free'], ['no peanuts', 'nut free'], ['peanut-free', 'nut free'], ['soya free', 'soy free'], ['free from soya', 'soy free'], ['no eggs', 'egg free']]) {
      if (!sameSet(names(S(q)), names(S(c)))) bad.push({ q, c, n: S(q).length, cn: S(c).length });
    }
    ok(bad, bad.length === 0);
  });
  it('G4 Almond milk, Soy milk and coconut yoghurt stay out of every bare dairy phrase (FM-38b contract)', () => {
    const banned = ['Almond milk (unsweetened)', 'Soy milk', 'Coconut yoghurt with pea protein (vanilla)'];
    const bad = [];
    for (const q of ['no milk', 'milk free', 'free from dairy', 'free from milk', 'dairy and gluten free', 'no cheese']) { const got = names(S(q)); const hit = banned.filter((b) => got.includes(b)); if (hit.length) bad.push({ q, hit }); }
    ok(bad, bad.length === 0);
  });
});

describe('U unrelated and plain searches are unchanged (frozen from 773cca3, identical on 1e6e88d and 27faeb71)', () => {
  const U = {"milk":["Soy milk","Full cream milk","Skim milk","Protein milk (A2)","Oat milk","Almond milk (unsweetened)","Protein shake (whey+milk)","Weetbix (2 biscuits+milk)","Coffee with full cream milk","Lite milk","Skim milk per 100 mL","Reduced fat milk"],"cheese":["Ricotta","Cottage cheese","Cheddar cheese"],"yoghurt":["Coconut yoghurt with pea protein (vanilla)","Greek yoghurt (plain, full fat)","Greek yoghurt (plain, low fat)","Chobani Greek yoghurt"],"chicken":["Chicken breast (raw)","Chicken breast (cooked)","Chicken thigh (cooked)","Chicken mince (raw)","Chicken rice bowl","Chicken stir fry with rice","Greek salad with chicken"],"bread":["Sourdough bread","Wholegrain bread","White bread"],"oat milk":["Oat milk","Soy milk","Full cream milk","Skim milk","Protein milk (A2)","Almond milk (unsweetened)","Rolled oats (dry)","Oatmeal (cooked)","Overnight oats","Protein shake (whey+milk)","Weetbix (2 biscuits+milk)","Coffee with full cream milk","Lite milk","Skim milk per 100 mL","Reduced fat milk"],"almond milk":["Almond milk (unsweetened)","Soy milk","Full cream milk","Skim milk","Protein milk (A2)","Oat milk","Almond butter","Almonds","Protein shake (whey+milk)","Weetbix (2 biscuits+milk)","Coffee with full cream milk","Lite milk","Skim milk per 100 mL","Reduced fat milk"],"soy milk":["Soy milk","Firm tofu","Tempeh","Edamame (cooked)","Full cream milk","Skim milk","Protein milk (A2)","Oat milk","Almond milk (unsweetened)","Protein shake (whey+milk)","Weetbix (2 biscuits+milk)","Coffee with full cream milk","Lite milk","Skim milk per 100 mL","Reduced fat milk"],"peanut butter":["Peanut butter (natural)","Almond butter"],"eggs":["Eggs (whole)","Eggs raw","Egg whites","Egg white omelette","Scrambled eggs (2 eggs)"],"fish":["Salmon fillet","Tuna in water (canned)","Tuna in springwater","Barramundi fillet"],"salmon":["Salmon fillet","Poke bowl (salmon)","Sushi roll (salmon, 6 pcs)"],"prawns":["Prawns (cooked)"],"sugar free":["Oat milk","Almond milk (unsweetened)"],"fat free":["Greek yoghurt (plain, full fat)","Greek yoghurt (plain, low fat)","Oat milk","Almond milk (unsweetened)","Avocado","Peanut butter (natural)","Almond butter","Olive oil","Coconut oil","Reduced fat milk"],"free":["Oat milk","Almond milk (unsweetened)"],"no sauce":["Subway 6\" Turkey (no sauce)","Quinoa (cooked)"],"free range eggs":["Eggs (whole)","Egg whites","Oat milk","Almond milk (unsweetened)","Orange","Scrambled eggs (2 eggs)","Egg white omelette","Orange juice","Eggs raw"],"chicken and rice":["Chicken rice bowl","Chicken stir fry with rice","Chicken breast (raw)","Chicken breast (cooked)","Chicken thigh (cooked)","Chicken mince (raw)","White rice (cooked)","Brown rice (cooked)","Rice cakes (plain)","Greek salad with chicken","Sushi roll (salmon, 6 pcs)"],"milk chocolate":["Soy milk","Full cream milk","Skim milk","Protein milk (A2)","Oat milk","Almond milk (unsweetened)","Protein shake (whey+milk)","Weetbix (2 biscuits+milk)","Coffee with full cream milk","Lite milk","Skim milk per 100 mL","Reduced fat milk","Tim Tam (chocolate biscuit)"],"cheese and tomato":["Cottage cheese","Ricotta","Cheddar cheese","Tomato"],"no":["Quinoa (cooked)","Subway 6\" Turkey (no sauce)"],"without":[],"with":["Coconut yoghurt with pea protein (vanilla)","Chicken stir fry with rice","Greek salad with chicken","Coffee with full cream milk"],"free from":["Oat milk","Almond milk (unsweetened)"],"and":[],"wheat":["Seitan"],"gluten":[],"dairy":["Greek yoghurt (plain, full fat)","Greek yoghurt (plain, low fat)","Chobani Greek yoghurt","Cottage cheese","Ricotta","Cheddar cheese","Full cream milk","Skim milk","Lite milk","Skim milk per 100 mL","Reduced fat milk","Oat milk","Almond milk (unsweetened)"]};
  for (const q of Object.keys(U)) it('U plain "' + q + '" returns the same rows in the same order as 773cca3', () => {
    const got = names(S(q, 100));
    ok({ q, got: got.slice(0, 4), want: U[q].slice(0, 4), n: got.length, wn: U[q].length }, sameList(got, U[q]));
  });
});

describe('R the route: the live leak phrases return 200, the old shape, at most 8 rows, none flagged, not empty', () => {
  const R = [['no milk', ['dairy']], ['milk free', ['dairy']], ['free from dairy', ['dairy']], ['dairy and gluten free', ['dairy', 'gluten']], ['dairy & gluten free', ['dairy', 'gluten']], ['dairy, gluten free', ['dairy', 'gluten']], ['gluten and dairy free', ['gluten', 'dairy']], ['free from nuts', ['nuts']], ['nut and egg free', ['nuts', 'eggs']], ['dairy free', ['dairy']]];
  for (const [q, flags] of R) it('R route "' + q + '": 200, 1 to 8 rows, 0 flagged for ' + flags.join('+'), async () => {
    const res = await route('q=' + encodeURIComponent(q));
    const b = res.body || {}; const got = names(b.foods || []);
    const leaks = got.filter((n) => flaggedBare(n, flags));
    ok({ q, s: res.status, got, leaks }, res.status === 200 && b.success === true && b.query === q && got.length > 0 && got.length <= 8 && leaks.length === 0 && (b.foods || []).every((x) => Object.keys(x).sort().join() === 'calories,carbs,fat,name,per100g,protein,serving,servingG'));
  });
});

describe('P signed-in profile parity: every row a list phrase returns passes the meal safety check for that allergy profile', () => {
  const P = [['dairy and gluten free', ['dairy', 'gluten']], ['no milk and eggs', ['dairy', 'eggs']], ['free from nuts and sesame', ['nuts', 'sesame']], ['soy, fish free', ['soy', 'fish']], ['no milk', ['dairy']], ['free from gluten', ['gluten']]];
  for (const [q, al] of P) it('P "' + q + '" against profile ' + al.join('+') + ': no meal-safety problem on any returned row, not empty', () => {
    const ex = safety.excludedFlags({ allergies: al }); const ct = safety.customTerms({ allergies: al });
    const got = S(q); const bad = [];
    for (const x of got) { const p = safety.mealProblems({ name: x.name, ingredients: [x.name] }, ex, ct); if (p && p.length) bad.push(x.name); }
    ok({ q, n: got.length, bad: bad.slice(0, 4), nBad: bad.length }, got.length > 0 && bad.length === 0);
  });
});
