/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA FM-38 locked tests v2 (owned by Elite QA, Sat 5 Dec 2026; commit unchanged; do not edit, skip, loosen or delete).
 * Replaces test_eqa_fm38_food_search.js, which is kept and marked superseded: T4b in that file pins src and afcd
 * on the six ruling rows, so adding the required Weetbix and meal-row citations would turn core red.
 * Brief: /workspace/desk/fitmunch/briefs/fm-38-food-search-brief-2026-12-05.md (sections 3 and 4).
 * Promise: food search finds Tim Tam and Weet-Bix whatever the punctuation, spacing or case, with a cited Tim Tam row,
 * and nothing else about search changes (existing results, order, route shape, allergen safety).
 * Files (repo root): this file + eqa_fm38_base_snapshot.json (frozen rows and results of main 57e992d).
 * Allowed fix: food-db.js only (+ the testMatch line). The test never needs a port for search rows; the route rows use
 * supertest on an express app, the same way test_eqa_round_b.js RB5 does.
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const foodDb = require('./food-db');
const safety = require('./lib/meal-safety');
const SNAP = JSON.parse(fs.readFileSync(path.join(__dirname, 'eqa_fm38_base_snapshot.json'), 'utf8'));

const TT = 'Tim Tam (chocolate biscuit)';
const WB = 'Weetbix (2 biscuits+milk)';
// Rows whose per-100g numbers are covered by the separate ruling file, so this lock only pins their name, serving and tags.
const MACRO_RULING_ROWS = new Set([WB, 'Chicken rice bowl', 'Chicken stir fry with rice', 'Acai bowl', 'Poke bowl (salmon)', 'Greek salad with chicken']);
const ok = (info, cond) => { expect(cond ? 'ok' : JSON.stringify(info)).toBe('ok'); };
const names = (rs) => rs.map((r) => r.name);
const S = (q, n = 100) => foodDb.searchFoods(q, n);
const app = express();
app.use('/api/foods', foodDb);
const route = async (qs) => request(app).get('/api/foods/search?' + qs);
const ALLERGY_GROUPS = ['gluten', 'dairy', 'eggs', 'nuts', 'soy', 'sesame', 'shellfish', 'fish'];
const unsafeFor = (name, group) => safety.mealProblems({ name }, safety.excludedFlags({ allergies: [group] }), safety.customTerms({ allergies: [group] }));

// ── T1 normal: Tim Tam ──────────────────────────────────────────────────────
describe('T1 Tim Tam is found, first, in every spelling a customer types', () => {
  for (const q of ['Tim Tam', 'tim tam', 'TIM TAM', 'timtam', 'TimTam', 'tim-tam', 'Tim-Tam', 'tim_tam', 'tim.tam', 'Tim  Tam', '  Tim Tam  ', 'Tim Tam!', '"Tim Tam"', 'tim tams', 'Tim Tams']) {
    it(`T1 searchFoods(${JSON.stringify(q)}) puts "${TT}" first, once`, () => {
      const r = names(S(q));
      ok({ q, r: r.slice(0, 5) }, r[0] === TT && r.filter((n) => n === TT).length === 1);
    });
  }
  it('T1 the route, with the default limit, returns Tim Tam first for "Tim Tam" and "timtam"', async () => {
    for (const q of ['Tim Tam', 'timtam']) {
      const res = await route('q=' + encodeURIComponent(q));
      ok({ q, status: res.status }, res.status === 200 && res.body.success === true && res.body.foods[0] && res.body.foods[0].name === TT);
    }
  });
  it('T1 the Tim Tam result carries a one-biscuit serving whose macros match its per-100g values', () => {
    const f = S('Tim Tam')[0] || {};
    const per = f.per100g || {};
    const k = (f.servingG || 0) / 100;
    ok(f, f.name === TT && f.serving === '1 biscuit' && f.servingG >= 15 && f.servingG <= 22
      && Math.abs(f.calories - Math.round(per.cal * k)) <= 1 && f.calories >= 75 && f.calories <= 115
      && Math.abs(f.protein - Math.round(per.p * k * 10) / 10) <= 0.1 && Math.abs(f.carbs - Math.round(per.c * k * 10) / 10) <= 0.1 && Math.abs(f.fat - Math.round(per.f * k * 10) / 10) <= 0.1);
  });
});

// ── T2 normal and edge: Weet-Bix ────────────────────────────────────────────
describe('T2 Weet-Bix is found, first, in every spelling a customer types', () => {
  // "weet bix" and "weetbix" already work on 57e992d (controls). The rest are red there.
  for (const q of ['weet-bix', 'Weet-Bix', 'WEET-BIX', 'weet bix', 'Weet Bix', 'weetbix', 'Weetbix', 'weet_bix', 'weet.bix', 'weet\u2011bix', 'weet\u2013bix', 'weet - bix', ' Weet-Bix ', 'Weet-Bix\u00ae', 'weet-bix!']) {
    it(`T2 searchFoods(${JSON.stringify(q)}) puts "${WB}" first, once`, () => {
      const r = names(S(q));
      ok({ q, r: r.slice(0, 5) }, r[0] === WB && r.filter((n) => n === WB).length === 1);
    });
  }
  it('T2 the route returns the Weetbix row first for "weet-bix" and "Weet-Bix"', async () => {
    for (const q of ['weet-bix', 'Weet-Bix']) {
      const res = await route('q=' + encodeURIComponent(q));
      ok({ q, status: res.status }, res.status === 200 && res.body.success === true && res.body.foods[0] && res.body.foods[0].name === WB);
    }
  });
});

// ── T3 the new row and the new tag ──────────────────────────────────────────
describe('T3 the Tim Tam row is cited, not invented', () => {
  const rows = foodDb.FOODS.filter((f) => /tim tam/i.test(f.name));
  const r = rows[0] || {};
  it('T3a exactly one Tim Tam row, with the brief name and the five brief tags', () => {
    ok(rows.map((x) => x.name), rows.length === 1 && r.name === TT && ['tim tam', 'timtam', 'biscuit', 'chocolate', 'snack'].every((t) => (r.tags || []).includes(t)));
  });
  it('T3b cites AFCD Release 3 food F001234 (biscuit, sweet, sandwich, cream filling, chocolate-coated, tim tam style) in afcd and src', () => {
    ok({ afcd: r.afcd, src: r.src }, String(r.afcd || '').toUpperCase() === 'F001234' && /AFCD Release 3/i.test(String(r.src || '')) && /F001234/.test(String(r.src || '')) && /tim tam style/i.test(String(r.src || '')));
  });
  it('T3c per-100g values match AFCD R3 F001234 (2080 kJ = 497 kcal, protein 5.4, fat 25.4, carbs 63.1)', () => {
    const near = (a, b, t) => Math.abs(Number(a) - b) <= t;
    ok({ cal: r.cal, p: r.p, c: r.c, f: r.f }, near(r.cal, 497.1, 2) && near(r.p, 5.4, 0.2) && near(r.f, 25.4, 0.2) && near(r.c, 63.1, 0.3));
  });
  it('T3d the serving is "1 biscuit", 15 to 22 g, and src says where the weight came from (AFCD or the pack label)', () => {
    ok({ serving: r.serving, servingG: r.servingG, src: r.src }, r.serving === '1 biscuit' && r.servingG >= 15 && r.servingG <= 22 && /(serv(e|ing)|label|pack)/i.test(String(r.src || '')));
  });
  it('T3e kcal agrees with 4P+4C+9F within 15 percent (no mistyped macro)', () => {
    const e = 4 * r.p + 4 * r.c + 9 * r.f;
    ok({ e, cal: r.cal }, Math.abs(r.cal - e) / e <= 0.15);
  });
  it('T3f the row names no supermarket and no "cheap"/"budget", and carries no diet or allergen-free tag', () => {
    const blob = JSON.stringify(r);
    ok(blob, !/woolworths|woolies|\bcoles\b|\baldi\b|\bIGA\b|costco|cheap|budget|\u2014/i.test(blob)
      && !(r.tags || []).some((t) => /vegan|vegetarian|free|plant|dairy-free|gluten/i.test(t)));
  });
  it('T3g the Weetbix row gains the tag "weet-bix" and keeps "weetbix"', () => {
    const w = foodDb.FOODS.find((f) => f.name === WB) || {};
    ok(w.tags, (w.tags || []).includes('weet-bix') && (w.tags || []).includes('weetbix'));
  });
});

// ── T4 nothing else changes ─────────────────────────────────────────────────
describe('T4 one row added, no other row changed or removed', () => {
  it('T4a the database is the 57e992d rows plus exactly one (Tim Tam)', () => {
    const now = foodDb.FOODS.map((f) => f.name);
    const was = SNAP.rows.map((x) => x.name);
    ok({ nowCount: now.length, wasCount: was.length }, now.length === was.length + 1 && was.every((n) => now.includes(n)) && now.filter((n) => !was.includes(n)).join() === TT);
  });
  it('T4b every old row keeps its name, serving and grams; tags only grow (Weetbix gets weet-bix); numbers, src and afcd are unchanged except the six ruling rows (R1 may add citations)', () => {
    const bad = [];
    for (const old of SNAP.rows) {
      const f = foodDb.FOODS.find((x) => x.name === old.name) || {};
      const ruling = MACRO_RULING_ROWS.has(old.name);
      const same = f.serving === old.serving && f.servingG === old.servingG
        && JSON.stringify((f.tags || []).filter((t) => !(old.name === WB && t === 'weet-bix'))) === JSON.stringify(old.tags)
        && (ruling || ((f.afcd || null) === old.afcd && (f.src || null) === old.src && f.cal === old.cal && f.p === old.p && f.c === old.c && f.f === old.f));
      if (!same) bad.push(old.name);
    }
    ok(bad, bad.length === 0);
  });
  it('T4c the info endpoint reports the new size and keeps its shape', async () => {
    const res = await request(app).get('/api/foods');
    const b = res.body || {};
    ok({ status: res.status, keys: Object.keys(b) }, res.status === 200 && b.service === 'fitmunch-food-db' && b.dbSize === foodDb.FOODS.length && b.noAuth === true
      && Object.keys(b.endpoints || {}).length === 2 && Array.isArray(b.categories) && b.categories.includes('tim tam'));
  });
});

// ── T5 guards: existing searches give the same results in the same order ────
describe('T5 existing searches are unchanged (names and order; a new Tim Tam hit is the only allowed difference)', () => {
  // "X free" queries are left out on purpose: on 57e992d they return the allergen typed ("dairy free" returns milk). R2 was dropped
  // (feature loss); that leak is FM-38b. A5 and A6 cover the hyphen forms only, so this guard must not pin spaced "X free".
  for (const q of Object.keys(SNAP.golden).filter((x) => !/\bfree\b/.test(x))) {
    it(`T5 searchFoods(${JSON.stringify(q)}) matches 57e992d`, () => {
      const want = SNAP.golden[q];
      const got = S(q).filter((x) => x.name !== TT);
      const same = JSON.stringify(names(got)) === JSON.stringify(names(want))
        && got.every((x, i) => MACRO_RULING_ROWS.has(x.name) || JSON.stringify(x) === JSON.stringify(want[i]));
      ok({ q, got: names(got), want: names(want) }, same);
    });
  }
  it('T5 the Tim Tam row never outranks an exact or prefix hit for another food', () => {
    for (const q of ['chicken', 'kangaroo', 'vegemite', 'weetbix', 'protein', 'milk']) {
      const got = names(S(q));
      const was = names(SNAP.golden[q] || S(q));
      ok({ q, got: got.slice(0, 3) }, got[0] === was[0]);
    }
  });
});

// ── T6 bad input and edge input ─────────────────────────────────────────────
describe('T6 nonsense input returns an empty list, never everything, never a crash', () => {
  const EMPTY = ['--', '---', '!!', '??', '...', '  ', ' - ', '\u2014\u2014', '%%', '()', '\u00ae\u00ae', 'a', 'a-', '-a', 'zzzz', 'xqzv', 'qq-qq', '12345678', '\u{1F36B}\u{1F36B}'];
  for (const q of EMPTY) {
    it(`T6 searchFoods(${JSON.stringify(q)}) is an empty list`, () => {
      const r = S(q);
      ok({ q, n: r.length, first: names(r).slice(0, 3) }, Array.isArray(r) && r.length === 0);
    });
  }
  it('T6 empty and missing queries return an empty list', () => {
    ok('empty', JSON.stringify([S(''), S(null), S(undefined)]) === '[[],[],[]]');
  });
  it('T6 the route answers punctuation-only and one-letter queries with 200 and an empty list', async () => {
    for (const q of ['--', '!!', '??', 'a', 'zzzz', '..', '%2D%2D']) {
      const res = await route('q=' + (q.startsWith('%') ? q : encodeURIComponent(q)));
      ok({ q, status: res.status, body: res.body }, res.status === 200 && res.body.success === true && Array.isArray(res.body.foods) && res.body.foods.length === 0);
    }
  });
  it('T6 a script tag or a 5000-character query returns quickly, as a list, without echoing markup into results', () => {
    const t0 = Date.now();
    const a = S('<script>alert(1)</script>');
    const b = S('tim tam '.repeat(625));
    ok({ ms: Date.now() - t0 }, Array.isArray(a) && Array.isArray(b) && Date.now() - t0 < 2000 && !JSON.stringify(a).includes('<script'));
  });
  it('T6 limit is honoured: limit 1 returns one result, and the route keeps its 20 cap', async () => {
    ok('limit1', S('weetbix', 1).length === 1 && S('chicken', 3).length === 3);
    const res = await route('q=protein&limit=999');
    ok({ n: (res.body.foods || []).length }, res.status === 200 && res.body.foods.length <= 20 && res.body.foods.length > 0);
  });
});

// ── T7 route shape ──────────────────────────────────────────────────────────
describe('T7 the route response keeps its shape', () => {
  it('T7 GET /api/foods/search?q=Tim%20Tam: success, query echoed, items have the old keys only', async () => {
    const res = await route('q=Tim%20Tam');
    const b = res.body || {};
    const f = (b.foods || [])[0] || {};
    ok({ status: res.status, keys: Object.keys(b), fkeys: Object.keys(f) },
      res.status === 200 && b.success === true && b.query === 'Tim Tam' && JSON.stringify(Object.keys(b).sort()) === JSON.stringify(['foods', 'query', 'success'])
      && JSON.stringify(Object.keys(f).sort()) === JSON.stringify(['calories', 'carbs', 'fat', 'name', 'per100g', 'protein', 'serving', 'servingG'])
      && JSON.stringify(Object.keys(f.per100g || {}).sort()) === JSON.stringify(['c', 'cal', 'f', 'p'])
      && ['calories', 'carbs', 'fat', 'protein', 'servingG'].every((k) => Number.isFinite(f[k])));
  });
  it('T7 a short query still answers { success: true, foods: [] } with no query key (as on 57e992d)', async () => {
    const res = await route('q=a');
    ok(res.body, JSON.stringify(res.body) === JSON.stringify({ success: true, foods: [] }));
  });
});

// ── T8 source rule ──────────────────────────────────────────────────────────
describe('T8 every row that cites an AFCD id carries a src that names AFCD Release 3 and that id', () => {
  it('T8 no afcd row without a matching src', () => {
    const bad = foodDb.FOODS.filter((f) => f.afcd && !(typeof f.src === 'string' && /AFCD/i.test(f.src) && f.src.toUpperCase().includes(String(f.afcd).toUpperCase()))).map((f) => f.name);
    ok(bad, bad.length === 0 && foodDb.FOODS.filter((f) => f.afcd).length >= 9);
  });
});

// ── A allergen controls ─────────────────────────────────────────────────────
describe('A allergen controls: search never hands an allergic customer a food the safety layer cannot flag', () => {
  it('A1 Tim Tam is flagged gluten, dairy and soy by the safety layer (AU label allergens), and no allergy lets it through unflagged', () => {
    const flags = [...safety.flagsInText(TT)];
    ok(flags, ['gluten', 'dairy', 'soy'].every((g) => flags.includes(g)));
    const open = ALLERGY_GROUPS.filter((g) => !unsafeFor(TT, g));
    ok({ open }, open.length === 0);
  });
  it('A2 every result for every Tim Tam spelling is blocked for each of the eight allergy groups (never unflagged)', () => {
    const leaks = [];
    for (const q of ['Tim Tam', 'timtam', 'tim-tam', 'Tim Tams']) {
      const r = S(q);
      if (!r.length) leaks.push({ q, why: 'no result' });
      for (const x of r) for (const g of ALLERGY_GROUPS) if (!unsafeFor(x.name, g)) leaks.push({ q, name: x.name, g });
    }
    ok(leaks.slice(0, 5), leaks.length === 0);
  });
  it('A3 control: Weetbix (wheat, milk) stays flagged gluten and dairy, and every spelling of it is blocked for each allergy group', () => {
    const flags = [...safety.flagsInText(WB)];
    ok(flags, ['gluten', 'dairy'].every((g) => flags.includes(g)));
    const leaks = [];
    for (const q of ['weetbix', 'weet-bix', 'Weet-Bix', 'weet bix']) {
      const r = S(q);
      if (!r.length) leaks.push({ q, why: 'no result' });
      for (const x of r) if (x.name === WB) for (const g of ALLERGY_GROUPS) if (!unsafeFor(x.name, g)) leaks.push({ q, g });
    }
    ok(leaks.slice(0, 5), leaks.length === 0);
  });
  it('A4 the new row is never reached through a diet or allergen-free query ("vegan", "dairy free", "gluten free", "soy free", "nut free", "egg free", "plant based")', () => {
    const hits = [];
    for (const q of ['vegan', 'dairy free', 'gluten free', 'soy free', 'nut free', 'egg free', 'plant based', 'vegetarian', 'dairy-free', 'gluten-free']) {
      for (const x of S(q)) if (x.name === TT || x.name === WB) hits.push({ q, name: x.name });
    }
    ok(hits, hits.length === 0);
  });
  // Normalising punctuation turns "dairy-free" into "dairy free", which already returns milk on 57e992d. Control: on 57e992d the hyphen forms return [].
  const FREE = [['dairy', 'dairy'], ['gluten', 'gluten'], ['nut', 'nuts'], ['peanut', 'nuts'], ['soy', 'soy'], ['egg', 'eggs'], ['sesame', 'sesame'], ['lactose', 'dairy'], ['shellfish', 'shellfish'], ['fish', 'fish']];
  const flagged = (row, flag) => safety.flagsInText(row.name).has(flag) || (row.tags || []).some((t) => safety.flagsInText(t).has(flag));
  it('A5 a hyphenated "X-free" query ("dairy-free", "gluten\u2013free", "nut_free", "soy.free") never returns a row the safety layer flags for X', () => {
    const leaks = [];
    for (const [word, flag] of FREE) {
      for (const sep of ['-', '\u2013', '\u2011', '_', '.']) {
        const q = word + sep + 'free';
        for (const x of S(q)) {
          const row = foodDb.FOODS.find((f) => f.name === x.name) || { name: x.name, tags: [] };
          if (flagged(row, flag)) leaks.push({ q, name: x.name, flag });
        }
      }
    }
    ok(leaks.slice(0, 6), leaks.length === 0);
  });
  it('A6 the same through the route: "dairy-free" and "gluten-free" never return a flagged row', async () => {
    const leaks = [];
    for (const [q, flag] of [['dairy-free', 'dairy'], ['gluten-free', 'gluten'], ['nut-free', 'nuts'], ['soy-free', 'soy'], ['egg-free', 'eggs']]) {
      const res = await route('q=' + encodeURIComponent(q));
      for (const x of (res.body.foods || [])) {
        const row = foodDb.FOODS.find((f) => f.name === x.name) || { name: x.name, tags: [] };
        if (flagged(row, flag)) leaks.push({ q, name: x.name });
      }
    }
    ok(leaks.slice(0, 6), leaks.length === 0);
  });
  it('A7 adding the row did not weaken the safety layer: gluten, dairy, soy and nut-allergy profiles still flag the old brand rows and templates', () => {
    ok('vegemite gluten', !!unsafeFor('Vegemite', 'gluten'));
    ok('milk dairy', !!unsafeFor('Full cream milk', 'dairy'));
    ok('soy milk soy', !!unsafeFor('Soy milk', 'soy'));
    ok('peanut butter nuts', !!unsafeFor('Peanut butter (natural)', 'nuts'));
    ok('arnotts tim tams nuts', !!unsafeFor("Arnott's Tim Tams", 'nuts'));
  });
});
