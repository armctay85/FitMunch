/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA FM-38 RULING file R1 (owned by Elite QA, Sat 5 Dec 2026; commit unchanged if adopted; do not edit, skip, loosen or delete).
 * Six rows hold per-serving numbers in the per-100g fields, so the app shows 506 kcal for one Weet-Bix serving.
 * NOT part of the brief's promise: red on main 57e992d for a reason that already exists in prod, and the brief says other foods and
 * routes are out of scope. Add this file's testMatch line ONLY if Ops Lead / Wilson rule R1 into this round (README-lock.md, EQA section of the brief).
 * Independent of the other ruling files and of test_eqa_fm38_food_search.js (no row here conflicts with a core row).
 */
const express = require('express');
const request = require('supertest');
const foodDb = require('./food-db');
const safety = require('./lib/meal-safety');
const ok = (info, cond) => { expect(cond ? 'ok' : JSON.stringify(info)).toBe('ok'); };
const S = (q, n = 100) => foodDb.searchFoods(q, n);
const app = express();
app.use('/api/foods', foodDb);

// ── R1 serving macros (numbers must add up for the serving shown) ───────────
describe('R1 the serving macros a customer sees are believable for the serving named', () => {
  const row = (n) => foodDb.FOODS.find((f) => f.name === n) || {};
  const first = (q) => S(q)[0] || {};
  it('R1a "Weet-Bix" (2 biscuits + 200 ml milk, 230 g) shows 190 to 260 kcal, 8 to 16 g protein, 25 to 42 g carbs, 2 to 6 g fat (AFCD F001844 biscuits + F005621 milk give about 208 kcal)', () => {
    const f = first('weetbix');
    ok(f, f.name === 'Weetbix (2 biscuits+milk)' && f.calories >= 190 && f.calories <= 260 && f.protein >= 8 && f.protein <= 16 && f.carbs >= 25 && f.carbs <= 42 && f.fat >= 2 && f.fat <= 6);
  });
  it('R1b the Weetbix per-100g fields are per 100 g: at most 130 kcal (a 230 g serving of cereal and milk)', () => {
    const f = first('weetbix');
    ok(f.per100g, f.per100g && f.per100g.cal <= 130 && f.per100g.cal >= 70);
  });
  for (const [n, lo, hi] of [['Chicken rice bowl', 350, 700], ['Chicken stir fry with rice', 350, 750], ['Acai bowl', 250, 550], ['Poke bowl (salmon)', 350, 650], ['Greek salad with chicken', 300, 600]]) {
    it(`R1 "${n}" shows ${lo} to ${hi} kcal for its serving and at most 250 kcal per 100 g`, () => {
      const r = row(n);
      const k = r.servingG / 100;
      ok({ n, kcal: Math.round(r.cal * k), per100: r.cal }, Math.round(r.cal * k) >= lo && Math.round(r.cal * k) <= hi && r.cal <= 250);
    });
  }
  it('R1 no row in the database shows more than 1000 kcal for its default serving, or more than 900 kcal per 100 g', () => {
    const bad = foodDb.FOODS.filter((f) => f.cal * f.servingG / 100 > 1000 || f.cal > 900).map((f) => f.name);
    ok(bad, bad.length === 0);
  });
});

