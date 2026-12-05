/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA FM-38 RULING file R3 (owned by Elite QA, Sat 5 Dec 2026; commit unchanged if adopted; do not edit, skip, loosen or delete).
 * A repeated q parameter is a 500, a negative limit truncates results, non-string input throws (brief section 0 says bad input means no crash).
 * NOT part of the brief's promise: red on main 57e992d for a reason that already exists in prod, and the brief says other foods and
 * routes are out of scope. Add this file's testMatch line ONLY if Ops Lead / Wilson rule R3 into this round (README-lock.md, EQA section of the brief).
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

// ── R3 route hardening ──────────────────────────────────────────────────────
describe('R3 odd requests do not crash the food search route', () => {
  it('R3a ?q=a&q=b (a repeated parameter) answers 200 with a list, not a 500', async () => {
    const res = await request(app).get('/api/foods/search?q=chicken&q=beef');
    ok({ status: res.status }, res.status === 200 && res.body.success === true && Array.isArray(res.body.foods));
  });
  it('R3b a negative, zero or non-numeric limit (-5, -1, 0, abc) returns the same list as the default limit, not a truncated one', async () => {
    const base = ((await request(app).get('/api/foods/search?q=chicken')).body.foods || []).map((x) => x.name);
    for (const l of ['-5', '-1', '0', 'abc']) {
      const res = await request(app).get('/api/foods/search?q=chicken&limit=' + l);
      ok({ l, got: (res.body.foods || []).length, want: base.length }, res.status === 200 && JSON.stringify((res.body.foods || []).map((x) => x.name)) === JSON.stringify(base));
    }
  });
  it('R3c searchFoods with a number, an object or an array does not throw and returns a list', () => {
    for (const v of [123, {}, ['tim', 'tam'], true]) {
      let out; let threw = null;
      try { out = foodDb.searchFoods(v); } catch (e) { threw = String(e); }
      ok({ v, threw }, threw === null && Array.isArray(out));
    }
  });
});
