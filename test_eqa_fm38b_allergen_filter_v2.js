/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA FM-38b locked tests, CORE (owned by Elite QA, Sat 5 Dec 2026; commit unchanged; do not edit, skip, loosen or delete).
 * Brief: /workspace/desk/fitmunch/briefs/fm-38b-allergen-filter-brief-2026-12-05.md (sections 3 and 4) plus the EQA rulings appended to it.
 * Promise: a negated food search ("dairy free", "gluten-free bread", "no nuts", "without soy", "non-dairy milk") never returns a row that
 * contains the allergen, never comes back empty when a safe matching row exists, and nothing else about search changes.
 * Files (repo root): this file + eqa_fm38b_positive_snapshot_v2.json. Allowed code: food-db.js only (+ the testMatch line).
 * Base: main AFTER the FM-38 PR merges (Tim Tam row, normaliser, X-free guard). Search rows use no port; route rows use supertest in-process.
 *
 * Oracles (all taken from the safety layer, never from the code under test):
 *   nameFlags(row)   = safety.flagsInText(row.name)
 *   strictFlags(row) = nameFlags + safety.flagsInText(tag) for each tag   (the definition FM-38 locks A5 and A6 use)
 *   A bare negated query (no food word left after the negation, e.g. "dairy free") must return EXACTLY the rows with no strict flag for the allergen.
 *   A negated query with a food word ("dairy free milk") must return EXACTLY the plain search for that word, in the same order, minus rows with a name flag.
 *   Tim Tam and Weetbix never come back for any negated query on one of the eight allergy groups (FM-38 lock A4 and A1 to A3).
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const foodDb = require('./food-db');
const safety = require('./lib/meal-safety');
const SNAP = JSON.parse(fs.readFileSync(path.join(__dirname, 'eqa_fm38b_positive_snapshot_v2.json'), 'utf8'));

const TT = 'Tim Tam (chocolate biscuit)';
const WB = 'Weetbix (2 biscuits+milk)';
const ok = (info, cond) => { expect(cond ? 'ok' : JSON.stringify(info)).toBe('ok'); };
const names = (rs) => rs.map((r) => r.name);
const S = (q, n = 500) => foodDb.searchFoods(q, n);
const app = express();
app.use('/api/foods', foodDb);
const route = async (qs) => request(app).get('/api/foods/search?' + qs);

// allergen word a customer types -> the safety-layer flags a row must not carry
const WORDS = {
  gluten: ['gluten'], wheat: ['gluten'], dairy: ['dairy'], lactose: ['dairy'], nut: ['nuts'], nuts: ['nuts'], peanut: ['nuts'], peanuts: ['nuts'],
  egg: ['eggs'], eggs: ['eggs'], soy: ['soy'], soya: ['soy'], sesame: ['sesame'], shellfish: ['shellfish'], fish: ['fish', 'shellfish'], meat: ['meat'],
};
const EIGHT = ['gluten', 'dairy', 'eggs', 'nuts', 'soy', 'sesame', 'shellfish', 'fish'];
const rowOf = (n) => foodDb.FOODS.find((f) => f.name === n);
const nameFlags = (row) => safety.flagsInText(row.name);
const strictFlags = (row) => { const s = new Set(nameFlags(row)); for (const t of row.tags || []) for (const x of safety.flagsInText(t)) s.add(x); return s; };
const touches = (set, flags) => flags.some((x) => set.has(x));
const isBlockedBrand = (n, flags) => (n === TT || n === WB) && flags.some((x) => EIGHT.includes(x));
const expectedBare = (flags) => foodDb.FOODS.filter((r) => !touches(strictFlags(r), flags) && !isBlockedBrand(r.name, flags)).map((r) => r.name);
const expectedWith = (food, flags) => S(food).map((x) => x.name).filter((n) => { const r = rowOf(n); return r && !touches(nameFlags(r), flags) && !isBlockedBrand(n, flags); });
const sameSet = (a, b) => JSON.stringify([...new Set(a)].sort()) === JSON.stringify([...new Set(b)].sort());
const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// every negation form a customer types, with punctuation, case and spacing variants
const NBSP = '\u00a0';
const forms = (w) => [
  `${w} free`, `${w}-free`, `${w}\u2013free`, `${w}\u2014free`, `${w}\u2011free`, `${w}_free`, `${w}.free`, `${w} - free`, `${w} \u2013 free`, `${w}free`,
  `${w.toUpperCase()} FREE`, `${w[0].toUpperCase()}${w.slice(1)}-Free`, `  ${w}   free  `, `${w}${NBSP}free`, `${w} free!`, `"${w} free"`,
  `no ${w}`, `No ${w}`, `NO ${w.toUpperCase()}`, `no-${w}`, `without ${w}`, `Without ${w}`, `non ${w}`, `non-${w}`, `non\u2013${w}`, `non${w}`, `${w}, free`,
];

describe('N1 bare negated queries: every allergen word in every form returns exactly the rows with no strict flag, never the allergen, never empty', () => {
  for (const [w, flags] of Object.entries(WORDS)) {
    it(`N1 "${w}": ${forms(w).length} forms are safe, complete and non-empty`, () => {
      const want = expectedBare(flags);
      const bad = [];
      for (const q of forms(w)) {
        const got = names(S(q));
        const leaks = got.filter((n) => { const r = rowOf(n); return !r || touches(strictFlags(r), flags) || isBlockedBrand(n, flags); });
        if (leaks.length || !got.length || !sameSet(got, want)) bad.push({ q, n: got.length, want: want.length, leaks: leaks.slice(0, 3) });
      }
      ok(bad.slice(0, 4), bad.length === 0 && want.length > 20);
    });
  }
  it('N1 tree nut forms ("tree nut free", "tree nuts free", "no tree nuts", "tree-nut-free") never return a nut row and are not empty', () => {
    const want = expectedBare(['nuts']);
    const bad = [];
    for (const q of ['tree nut free', 'tree nuts free', 'no tree nuts', 'tree-nut-free', 'without tree nuts', 'non tree nut']) {
      const got = names(S(q));
      if (!got.length || !sameSet(got, want)) bad.push({ q, n: got.length, want: want.length });
    }
    ok(bad, bad.length === 0);
  });
});

describe('N2 negated queries with a food word: the plain search for that word minus rows that carry the allergen, same order', () => {
  const FOOD_WORDS = ['milk', 'yoghurt', 'bread', 'snack', 'rice', 'protein', 'breakfast', 'chicken', 'oats', 'cheese', 'biscuit', 'bar', 'butter', 'pasta', 'salad', 'bowl', 'drink', 'spread'];
  for (const [w, flags] of Object.entries(WORDS)) {
    it(`N2 "${w}" with ${FOOD_WORDS.length} food words in 6 forms: exact, safe, ordered`, () => {
      const bad = [];
      for (const fw of FOOD_WORDS) {
        const want = expectedWith(fw, flags);
        for (const q of [`${w} free ${fw}`, `${w}-free ${fw}`, `${fw} ${w}-free`, `no ${w} ${fw}`, `${fw} without ${w}`, `non-${w} ${fw}`]) {
          const got = names(S(q));
          if (!sameList(got, want)) bad.push({ q, got: got.slice(0, 3), want: want.slice(0, 3), n: got.length, wn: want.length });
        }
      }
      ok(bad.slice(0, 4), bad.length === 0);
    });
  }
  it('N2 named cases from the brief: "dairy free yoghurt" is exactly the coconut yoghurt row, never a dairy yoghurt', () => {
    for (const q of ['dairy free yoghurt', 'dairy-free yoghurt', 'Dairy Free Yoghurt', 'no dairy yoghurt', 'without dairy yoghurt', 'non-dairy yoghurt', 'yoghurt dairy free', 'lactose free yoghurt']) {
      ok({ q, got: names(S(q)) }, sameList(names(S(q)), ['Coconut yoghurt with pea protein (vanilla)']));
    }
  });
  it('N2 named cases: "dairy free milk" and "non dairy milk" return the plant milks (oat, almond, soy) and no cow milk', () => {
    for (const q of ['dairy free milk', 'dairy-free milk', 'non dairy milk', 'non-dairy milk', 'no dairy milk', 'milk without dairy', 'lactose free milk']) {
      const got = names(S(q));
      ok({ q, got }, ['Oat milk', 'Almond milk (unsweetened)', 'Soy milk'].every((n) => got.includes(n)) && got.every((n) => !/cream milk|skim|lite milk|reduced fat|protein milk/i.test(n)));
    }
  });
  it('N2 named cases: "soy free milk" drops Soy milk and keeps Oat and Almond milk; "nut free milk" drops Almond milk', () => {
    const a = names(S('soy free milk')); const b = names(S('nut free milk'));
    ok({ a }, !a.includes('Soy milk') && a.includes('Oat milk') && a.includes('Almond milk (unsweetened)'));
    ok({ b }, !b.includes('Almond milk (unsweetened)') && b.includes('Oat milk') && b.includes('Soy milk'));
  });
  it('N2 named cases: "gluten free bread" returns no bread row (every bread row in the data carries gluten) and never an empty-by-error: oat milk and rye-like rows do not leak in', () => {
    for (const q of ['gluten free bread', 'gluten-free bread', 'GLUTEN FREE BREAD', 'no gluten bread', 'wheat free bread', 'bread without gluten', 'non-gluten bread']) {
      const got = names(S(q));
      ok({ q, got }, got.every((n) => { const r = rowOf(n); return r && !nameFlags(r).has('gluten'); }) && !got.some((n) => /bread/i.test(n)));
    }
  });
});

describe('N3 more than one negation in one query: every named allergen is excluded', () => {
  const MULTI = [
    ['gluten free dairy free', ['gluten', 'dairy'], ''], ['no gluten no dairy', ['gluten', 'dairy'], ''], ['dairy-free gluten-free', ['gluten', 'dairy'], ''],
    ['gluten free, dairy free', ['gluten', 'dairy'], ''], ['without nuts without eggs', ['nuts', 'eggs'], ''], ['no nuts soy free', ['nuts', 'soy'], ''],
    ['gluten free dairy free milk', ['gluten', 'dairy'], 'milk'], ['dairy free nut free snack', ['dairy', 'nuts'], 'snack'], ['no egg no soy protein', ['eggs', 'soy'], 'protein'],
    ['sesame free shellfish free fish free', ['sesame', 'shellfish', 'fish'], ''],
  ];
  for (const [q, flags, fw] of MULTI) {
    it(`N3 ${JSON.stringify(q)} excludes ${flags.join(' and ')}`, () => {
      const got = names(S(q));
      const leaks = got.filter((n) => { const r = rowOf(n); return !r || touches(fw ? nameFlags(r) : strictFlags(r), flags) || isBlockedBrand(n, flags); });
      const want = fw ? expectedWith(fw, flags) : expectedBare(flags);
      ok({ q, leaks: leaks.slice(0, 3), n: got.length, want: want.length }, leaks.length === 0 && (fw ? sameList(got, want) : sameSet(got, want)) && (want.length > 0 ? got.length > 0 : true));
    });
  }
});

describe('N4 rule-level corpus: every allergen against every tag and every name word in the data', () => {
  const tagWords = [...new Set(foodDb.FOODS.flatMap((f) => [...(f.tags || []), ...f.name.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(' ')]).map((t) => t.toLowerCase().trim()).filter((t) => t.length >= 3))];
  const parsesAsNegation = (t) => /\b(free|no|non|without)\b/.test(t) || Object.keys(WORDS).some((w) => new RegExp(`(^|\\s)${w}s?(\\s|$)`).test(t) && /free/.test(t));
  const food = tagWords.filter((t) => !parsesAsNegation(t) && !Object.keys(WORDS).includes(t));
  for (const [w, flags] of [['gluten', ['gluten']], ['dairy', ['dairy']], ['nut', ['nuts']], ['egg', ['eggs']], ['soy', ['soy']], ['sesame', ['sesame']], ['shellfish', ['shellfish']], ['fish', ['fish', 'shellfish']], ['meat', ['meat']]]) {
    it(`N4 "${w} free X", "no ${w} X" and "X without ${w}" for ${food.length} food words X: never the allergen, exact, ordered`, () => {
      const bad = [];
      let nonEmpty = 0;
      for (const fw of food) {
        const want = expectedWith(fw, flags);
        if (want.length) nonEmpty += 1;
        for (const q of [`${w} free ${fw}`, `no ${w} ${fw}`, `${fw} without ${w}`]) {
          const got = names(S(q));
          if (!sameList(got, want)) bad.push({ q, got: got.slice(0, 2), want: want.slice(0, 2) });
        }
      }
      ok({ bad: bad.slice(0, 4), n: bad.length }, bad.length === 0 && nonEmpty > 20);
    });
  }
});

describe('N5 plain searches are unchanged against the FM-38 baseline (names and order; a Tim Tam hit is the only allowed difference)', () => {
  for (const q of Object.keys(SNAP.queries)) {
    it(`N5 searchFoods(${JSON.stringify(q)}) equals the baseline list`, () => {
      const want = SNAP.queries[q].filter((n) => n !== TT);
      const got = names(S(q, 100)).filter((n) => n !== TT);
      ok({ q, got: got.slice(0, 4), want: want.slice(0, 4), gn: got.length, wn: want.length }, sameList(got, want));
    });
  }
  it('N5 the route gives the same first page for plain "milk", "bread", "yoghurt" and "peanut" as the library', async () => {
    for (const q of ['milk', 'bread', 'yoghurt', 'peanut']) {
      const res = await route('q=' + q);
      ok({ q, status: res.status }, res.status === 200 && sameList(names(res.body.foods || []), names(S(q, 8))));
    }
  });
  it('N5 an unknown "free" word is a plain search, not a filter ("sugar free", "fat free", "coconut free"): no throw, same list as the baseline', () => {
    ok('sugar free', sameList(names(S('sugar free', 100)).filter((n) => n !== TT), SNAP.queries['sugar free']));
    ok('fat free', sameList(names(S('fat free', 100)).filter((n) => n !== TT), SNAP.queries['fat free']));
    ok('coconut free', Array.isArray(S('coconut free')));
  });
});

describe('N6 bad input and limits on negated queries: no crash, no leak, no wrong shape', () => {
  it('N6 "dairy free zzzz", "gluten free xqzv", "no nuts 12345678" and "free dairy qq-qq" are empty lists (the food word matches nothing)', () => {
    for (const q of ['dairy free zzzz', 'gluten free xqzv', 'no nuts 12345678', 'without soy qq-qq']) ok({ q, got: names(S(q)) }, sameList(names(S(q)), []));
  });
  it('N6 the words alone ("free", "no", "without", "non", "free free", "no no") do not throw and return a list', () => {
    for (const q of ['free', 'no', 'without', 'non', 'free free', 'no no', 'non non', '-free', 'free-', 'no-', '-no']) ok(q, Array.isArray(S(q)));
  });
  it('N6 non-string and odd input never throws: array, object, number, null, undefined, boolean, very long, markup', () => {
    const t0 = Date.now();
    for (const q of [['dairy free'], { q: 'dairy free' }, 12345, null, undefined, true, 'dairy free '.repeat(500), '<script>dairy free</script>', 'dairy free\u0000', 'dairy free\n\tmilk', 'DAIRY FREE \u00e9\u00e9']) ok(String(q).slice(0, 20), Array.isArray(S(q)));
    ok('slow', Date.now() - t0 < 3000);
  });
  it('N6 markup and a long query do not put the allergen back or echo markup into results', () => {
    for (const q of ['<b>dairy free</b>', 'dairy free '.repeat(500), 'dairy-free <script>x</script>']) {
      const got = S(q);
      ok(q.slice(0, 20), got.every((x) => { const r = rowOf(x.name); return r && !strictFlags(r).has('dairy'); }) && !JSON.stringify(got).includes('<script'));
    }
  });
  it('N6 limit is honoured on a negated query: limit 1 gives one row, 3 gives three, 0 or -2 or "abc" gives the default 8, and none leak', () => {
    ok('1', S('dairy free', 1).length === 1 && S('no nuts', 3).length === 3);
    for (const l of [0, -2, 'abc', NaN, undefined]) { const r = foodDb.searchFoods('gluten free', l); ok({ l, n: r.length }, r.length === 8 && r.every((x) => !strictFlags(rowOf(x.name)).has('gluten'))); }
  });
  it('N6 the route: negated queries return 200, the old shape, at most the limit, and no row with the allergen', async () => {
    for (const [q, flags, bare] of [['dairy free', ['dairy'], true], ['gluten-free', ['gluten'], true], ['no nuts', ['nuts'], true], ['without soy', ['soy'], true], ['egg free', ['eggs'], true], ['sesame\u2013free', ['sesame'], true], ['dairy free yoghurt', ['dairy'], false], ['non-dairy milk', ['dairy'], false]]) {
      const fl = (r) => (bare ? strictFlags(r) : nameFlags(r));
      const res = await route('q=' + encodeURIComponent(q));
      const b = res.body || {};
      ok({ q, status: res.status, keys: Object.keys(b) }, res.status === 200 && b.success === true && b.query === q && JSON.stringify(Object.keys(b).sort()) === JSON.stringify(['foods', 'query', 'success']) && b.foods.length > 0 && b.foods.length <= 8);
      ok({ q, leaks: names(b.foods).filter((n) => touches(fl(rowOf(n)), flags)) }, b.foods.every((x) => !touches(fl(rowOf(x.name)), flags) && Object.keys(x).sort().join() === 'calories,carbs,fat,name,per100g,protein,serving,servingG'));
    }
  });
  it('N6 the route copes with a repeated q and a hostile limit on a negated query', async () => {
    const a = await route('q=dairy%20free&q=gluten%20free');
    ok({ s: a.status }, a.status === 200 && Array.isArray(a.body.foods));
    for (const l of ['-5', '0', 'abc', '9999', '1e9']) { const r = await route('q=dairy%20free&limit=' + l); ok({ l, s: r.status }, r.status === 200 && r.body.foods.length >= 1 && r.body.foods.length <= 20 && r.body.foods.every((x) => !strictFlags(rowOf(x.name)).has('dairy'))); }
  });
});

describe('N7 signed-in allergen profile parity: logging any returned item raises no flag for the profile that searched', () => {
  const PROFILES = [['dairy', 'dairy'], ['gluten', 'gluten'], ['nut', 'nuts'], ['peanut', 'nuts'], ['egg', 'eggs'], ['soy', 'soy'], ['sesame', 'sesame'], ['shellfish', 'shellfish'], ['fish', 'fish']];
  for (const [w, g] of PROFILES) {
    it(`N7 profile "${g}": every row a "${w} free ..." search returns passes the meal safety check for that profile`, () => {
      const ex = safety.excludedFlags({ allergies: [g] }); const ct = safety.customTerms({ allergies: [g] });
      const bad = [];
      for (const q of [`${w} free`, `no ${w}`, `${w} free milk`, `${w} free snack`, `${w}-free rice`, `without ${w} protein`, `${w} free breakfast`, `${w} free yoghurt`]) {
        for (const x of S(q)) {
          const p = safety.mealProblems({ name: x.name, ingredients: [x.name] }, ex, ct);
          if (p && p.length) bad.push({ q, name: x.name, p: JSON.stringify(p).slice(0, 80) });
        }
      }
      ok(bad.slice(0, 4), bad.length === 0);
    });
  }
  it('N7 the other direction: a profile that excludes dairy still blocks the dairy rows the plain search returns (the safety layer is not weakened)', () => {
    const ex = safety.excludedFlags({ allergies: ['dairy'] }); const ct = safety.customTerms({ allergies: ['dairy'] });
    for (const n of ['Full cream milk', 'Cheddar cheese', 'Greek yoghurt (plain, full fat)', TT, WB]) {
      const p = n === TT && !rowOf(TT) ? ['absent'] : safety.mealProblems({ name: n, ingredients: [n] }, ex, ct);
      ok(n, p && p.length > 0);
    }
  });
});

describe('N8 Tim Tam and Weetbix (FM-38 locks A1 to A4) never come back for a negated query on the eight allergy groups', () => {
  it('N8 for every allergen word and form, bare or with a food word, neither row is returned', () => {
    const hits = [];
    for (const [w, flags] of Object.entries(WORDS)) {
      if (!flags.some((x) => EIGHT.includes(x))) continue;
      for (const q of [...forms(w), `${w} free biscuit`, `${w} free snack`, `${w} free breakfast`, `${w} free cereal`, `no ${w} weetbix`, `${w} free tim tam`, `${w} free weet-bix`]) {
        for (const x of S(q)) if (x.name === TT || x.name === WB) hits.push({ q, name: x.name });
      }
    }
    ok(hits.slice(0, 4), hits.length === 0);
  });
  it('N8 plain "tim tam", "weet-bix", "weetbix" still find their rows, and plain "vegan" still excludes both (they are not narrowed by this round)', () => {
    ok('tt', names(S('Tim Tam')).includes(TT) || !rowOf(TT));
    ok('wb', names(S('weetbix')).includes(WB) && names(S('weet-bix')).includes(WB));
    ok('vegan', !names(S('vegan')).includes(TT) && !names(S('vegan')).includes(WB));
  });
});

describe('N9 nothing else moves: row count, row fields other than the allergen fields, info endpoint, result keys', () => {
  it('N9 results carry only the old keys (no allergen field leaks into the response)', () => {
    for (const q of ['chicken', 'dairy free', 'no nuts', 'dairy free milk', 'milk']) for (const x of S(q, 5)) ok({ q, keys: Object.keys(x) }, Object.keys(x).sort().join() === 'calories,carbs,fat,name,per100g,protein,serving,servingG');
  });
  it('N9 the info endpoint keeps its shape and dbSize equals FOODS.length', async () => {
    const res = await request(app).get('/api/foods');
    const b = res.body || {};
    ok({ s: res.status, k: Object.keys(b) }, res.status === 200 && b.service === 'fitmunch-food-db' && b.dbSize === foodDb.FOODS.length && b.noAuth === true && Object.keys(b.endpoints || {}).length === 2 && Array.isArray(b.categories));
  });
  it('N9 no row is removed and no row loses a name, serving, grams, source or tag against the frozen baseline rows in the snapshot', () => {
    const bad = [];
    for (const old of SNAP.rows) {
      const f = rowOf(old.name) || {};
      if (!(f.serving === old.serving && f.servingG === old.servingG && (f.afcd || null) === old.afcd && (f.src || null) === old.src && (old.tags || []).every((t) => (f.tags || []).includes(t)))) bad.push(old.name);
    }
    ok(bad, bad.length === 0 && foodDb.FOODS.length >= SNAP.rows.length);
  });
});
