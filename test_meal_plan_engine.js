'use strict';
const { FOODS: FOOD_DB } = require('./food-db');

/**
 * Meal plan: every day within ±5% of the calorie target, the AI output is
 * checked and corrected, a slow AI never turns into a 500 or a timeout, and
 * the shopping list combines quantities across the week.
 */

jest.mock('./lib/ai-client', () => ({
  hasProvider: jest.fn(() => true),
  providerName: jest.fn(() => 'xai'),
  chatJson: jest.fn(),
}));
jest.mock('./lib/ai-usage', () => ({
  refundSmokeOnFailure: () => {},
  refundAiCall: jest.fn(async () => true),
  checkAndConsume: jest.fn(async () => ({ allowed: true, remaining: 9 })),
}));
jest.mock('./server/storage.js', () => ({
  getUserById: jest.fn(async () => ({ id: 'u1', settings: { aiDataConsent: true } })),
  getProfile: jest.fn(async () => ({ dietaryPreferences: [], allergies: [] })), // no saved filters (#127a)
  effectiveTier: () => 'free',
}));

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const engine = require('./lib/meal-plan-engine');
const aiClient = require('./lib/ai-client');

const within5 = (v, t) => Math.abs(v - t) <= t * 0.05;
const sumMeals = (day) => engine.SLOTS.reduce((s, k) => s + (day.meals[k] ? day.meals[k].calories : 0), 0);

function expectEveryDayOnTarget(plan, calories, days = 7) {
  expect(plan.days).toHaveLength(days);
  for (const day of plan.days) {
    expect(day.dailyTotals.calories).toBe(sumMeals(day));
    expect(within5(day.dailyTotals.calories, calories)).toBe(true);
  }
  expect(within5(plan.avgDailyCalories, calories)).toBe(true);
  expect(engine.everyDayOnTarget(plan, calories)).toBe(true);
}

function aiMeal(name, calories, ingredients = [{ item: 'Chicken breast', qty: '150g' }, { item: 'Eggs', qty: '2 large' }]) {
  return { name, ingredients, calories, protein: Math.round(calories / 16), carbs: Math.round(calories / 9), fat: Math.round(calories / 40), prepMins: 10 };
}
function aiDay(day, perMeal) {
  return { day, meals: { breakfast: aiMeal('B', perMeal[0]), lunch: aiMeal('L', perMeal[1]), dinner: aiMeal('D', perMeal[2]), snack: aiMeal('S', perMeal[3]) }, dailyTotals: { calories: 99999 } };
}
const NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const aiPlan = (perMeal, n = 7) => ({ planName: 'AI plan', summary: 's', days: NAMES.slice(0, n).map((d) => aiDay(d, perMeal)), weeklyBudgetEst: 110, avgDailyCalories: 2100 });

describe('food-DB plan builder', () => {
  for (const calories of [1200, 1500, 1800, 2100, 2500, 3000, 3600, 4500]) {
    for (const dietary of [[], ['vegetarian'], ['gluten free'], ['dairy free', 'nut free'], ['vegetarian', 'gluten free', 'dairy free', 'nut free']]) {
      it(`7 days at ${calories} kcal (${dietary.join(', ') || 'no filters'}): every day within ±5%`, () => {
        expectEveryDayOnTarget(engine.buildPlan({ calories, protein: 150, days: 7, dietary }), calories);
      });
    }
  }

  it('honours dietary filters', () => {
    const plan = engine.buildPlan({ calories: 2100, protein: 120, days: 7, dietary: ['vegetarian', 'nut free'] });
    const text = JSON.stringify(plan).toLowerCase();
    for (const banned of ['chicken', 'beef', 'salmon', 'tuna', 'barramundi', 'peanut', 'almond']) expect(text).not.toContain(banned);
  });

  it('gives 7 different days a variety of meals', () => {
    const plan = engine.buildPlan({ calories: 2100, protein: 100, days: 7 });
    expect(new Set(plan.days.map((d) => d.meals.dinner.name)).size).toBeGreaterThanOrEqual(5);
    expect(plan.days.map((d) => d.day)).toEqual(NAMES);
  });
});

describe('AI plan check and correction', () => {
  it('rejects the audit case: 1 day back when 7 were asked for', () => {
    const r = engine.normaliseAiPlan(aiPlan([420, 380, 520, 180], 1), { calories: 2100, days: 7, protein: 160 });
    expect(r).toEqual({ ok: false, reason: 'only_1_of_7_days' });
  });

  it('scales 1500 kcal days up to a 2100 target, re-totals them and scales the quantities', () => {
    const r = engine.normaliseAiPlan(aiPlan([420, 380, 520, 180]), { calories: 2100, days: 7, protein: 160 });
    expect(r.ok).toBe(true);
    expect(r.scaledDays).toBe(7);
    expectEveryDayOnTarget(r.plan, 2100);
    expect(r.plan.days[0].meals.breakfast.ingredients[0].qty).toBe('210g'); // 150g x 1.4
    expect(r.plan.days[0].meals.breakfast.ingredients[1].qty).toBe('3 large'); // 2 x 1.4 -> 3
    expect(r.plan.avgDailyCalories).not.toBe(99999);
  });

  it('ignores the AI\'s own dailyTotals and leaves on-target days alone', () => {
    const r = engine.normaliseAiPlan(aiPlan([500, 550, 700, 300]), { calories: 2100, days: 7, protein: 160 });
    expect(r.ok).toBe(true);
    expect(r.scaledDays).toBe(0);
    expect(r.plan.days[0].dailyTotals.calories).toBe(2050);
  });

  it('rejects a day too far off to scale, and days missing meals', () => {
    expect(engine.normaliseAiPlan(aiPlan([200, 200, 300, 100]), { calories: 2100, days: 7 }).ok).toBe(false);
    const broken = aiPlan([500, 550, 700, 300]);
    delete broken.days[3].meals.lunch;
    delete broken.days[3].meals.dinner;
    expect(engine.normaliseAiPlan(broken, { calories: 2100, days: 7 })).toEqual({ ok: false, reason: 'day_4_missing_meals' });
  });
});

describe('generatePlan: AI, one retry, then the builder, inside a time budget', () => {
  const input = { calories: 2100, protein: 160, days: 7, dietary: [] };

  it('uses a valid AI plan', async () => {
    const r = await engine.generatePlan(input, { callAi: async () => ({ ok: true, provider: 'xai', data: aiPlan([500, 550, 700, 300]) }) });
    expect(r.source).toBe('ai');
    expectEveryDayOnTarget(r.plan, 2100);
  });

  it('retries once after a short plan, then uses the retry', async () => {
    const callAi = jest.fn()
      .mockResolvedValueOnce({ ok: true, data: aiPlan([420, 380, 520, 180], 1) })
      .mockResolvedValueOnce({ ok: true, provider: 'xai', data: aiPlan([420, 380, 520, 180]) });
    const r = await engine.generatePlan(input, { callAi });
    expect(callAi).toHaveBeenCalledTimes(2);
    expect(r.source).toBe('ai_retry');
    expect(r.attempts).toEqual(['only_1_of_7_days']);
    expectEveryDayOnTarget(r.plan, 2100);
  });

  it('falls back to the builder after two bad AI answers', async () => {
    const callAi = jest.fn().mockResolvedValue({ ok: true, data: aiPlan([100, 100, 100, 100], 7) });
    const r = await engine.generatePlan(input, { callAi });
    expect(callAi).toHaveBeenCalledTimes(2);
    expect(r.source).toBe('builder');
    expectEveryDayOnTarget(r.plan, 2100);
  });

  it('timeout path: a hung AI call is cut at the attempt limit, not retried, and the builder answers inside the budget', async () => {
    const callAi = jest.fn(() => new Promise(() => {}));
    const t0 = Date.now();
    const r = await engine.generatePlan(input, { callAi, budgetMs: 400, attemptMs: 150, minRetryMs: 100 });
    expect(Date.now() - t0).toBeLessThan(400);
    expect(callAi).toHaveBeenCalledTimes(1);
    expect(r.attempts).toEqual(['timeout']);
    expect(r.source).toBe('builder');
    expectEveryDayOnTarget(r.plan, 2100);
  });

  it('a thrown AI error goes to the retry, then the builder', async () => {
    const callAi = jest.fn().mockRejectedValue(new Error('socket hang up'));
    const r = await engine.generatePlan(input, { callAi });
    expect(callAi).toHaveBeenCalledTimes(2);
    expect(r.source).toBe('builder');
  });
});

describe('POST /api/meal-plan/generate', () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';
  const token = jwt.sign({ userId: 'u1' }, process.env.JWT_SECRET);
  const app = express();
  app.use(express.json());
  app.use('/api/meal-plan', require('./meal-planner'));
  const post = (body) => request(app).post('/api/meal-plan/generate').set('Authorization', `Bearer ${token}`).send(body);

  afterEach(() => {
    delete process.env.MEAL_PLAN_BUDGET_MS;
    delete process.env.MEAL_PLAN_ATTEMPT_MS;
    aiClient.chatJson.mockReset();
    aiClient.hasProvider.mockReturnValue(true);
  });

  it('timeout path: a hung AI gives 200 with a full 7-day plan inside the budget, never a 500', async () => {
    process.env.MEAL_PLAN_BUDGET_MS = '600';
    process.env.MEAL_PLAN_ATTEMPT_MS = '250';
    aiClient.chatJson.mockImplementation(() => new Promise(() => {}));
    const t0 = Date.now();
    const res = await post({ goal: 'lose_weight', calories: 2100, protein: 160, days: 7 });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('builder');
    expectEveryDayOnTarget(res.body.plan, 2100);
  });

  it('the audit\'s 1-day 1500 kcal AI answer never reaches the user', async () => {
    aiClient.chatJson.mockResolvedValue({ ok: true, provider: 'xai', data: aiPlan([420, 380, 520, 180], 1) });
    const res = await post({ calories: 2100, protein: 160, days: 7 });
    expect(res.status).toBe(200);
    // Six days are missing from a 1-day answer: each is asked for once more, never the whole week.
    expect(aiClient.chatJson.mock.calls.length).toBeGreaterThanOrEqual(7);
    expect(aiClient.chatJson.mock.calls.length).toBeLessThanOrEqual(13);
    expect(res.body.source).toBe('builder');
    expectEveryDayOnTarget(res.body.plan, 2100);
  });

  it('a valid AI plan is returned with every day on target', async () => {
    aiClient.chatJson.mockResolvedValue({ ok: true, provider: 'xai', data: aiPlan([420, 380, 520, 180]) });
    const res = await post({ calories: 2100, protein: 160, days: 7 });
    expect(res.body.source).toBe('ai');
    expectEveryDayOnTarget(res.body.plan, 2100);
    // One small call per day, not one 8192-token week.
    expect(aiClient.chatJson).toHaveBeenCalledTimes(7);
    const prompt = aiClient.chatJson.mock.calls[0][0].messages[0].content;
    expect(prompt).toContain('Return EXACTLY 1 entry in "days", for Monday only.');
    expect(prompt).toContain('MUST add up to 2100 kcal');
    for (const [opts] of aiClient.chatJson.mock.calls) {
      expect(opts).toMatchObject({ maxTokens: 1280, route: '/meal-plan/generate', providerTimeoutMs: 13000, timeoutMs: 13000 });
      // A real chain budget, so a slow first provider fails over inside the request.
      expect(opts.budgetMs).toBeGreaterThan(30000);
      expect(opts.budgetMs).toBeLessThanOrEqual(40000);
    }
  });

  it('defaults: 45s budget and 40s attempt, tunable with MEAL_PLAN_BUDGET_MS and MEAL_PLAN_ATTEMPT_MS', async () => {
    aiClient.chatJson.mockResolvedValue({ ok: true, provider: 'xai', data: aiPlan([420, 380, 520, 180]) });
    await post({ calories: 2100, protein: 160, days: 7 });
    const fromDefault = aiClient.chatJson.mock.calls[0][0].budgetMs;
    expect(fromDefault).toBeGreaterThan(38000);
    expect(fromDefault).toBeLessThanOrEqual(39000);
    aiClient.chatJson.mockClear();
    process.env.MEAL_PLAN_BUDGET_MS = '30000';
    process.env.MEAL_PLAN_ATTEMPT_MS = '20000';
    await post({ calories: 2100, protein: 160, days: 7 });
    const tuned = aiClient.chatJson.mock.calls[0][0].budgetMs;
    expect(tuned).toBeGreaterThan(18000);
    expect(tuned).toBeLessThanOrEqual(19000);
  });

  it('a day that keeps failing is retried once, then the whole week falls back with exactly one refund', async () => {
    const aiUsage = require('./lib/ai-usage');
    aiUsage.refundAiCall.mockClear();
    aiUsage.checkAndConsume.mockClear();
    aiClient.chatJson.mockImplementation(async (opts) => {
      if (/for Sunday only/.test(opts.messages[0].content)) return { ok: false, error: 'provider_error', status: 500 };
      return { ok: true, provider: 'xai', data: aiPlan([500, 550, 700, 300]) };
    });
    const res = await post({ calories: 2050, protein: 120, days: 7 });
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('builder');
    expect(res.body.notice).toBe("The AI didn't answer, so this plan was built from our food database to your targets. It didn't use an AI credit.");
    const sunday = aiClient.chatJson.mock.calls.filter((c) => /for Sunday only/.test(c[0].messages[0].content));
    expect(sunday).toHaveLength(2);
    expect(aiClient.chatJson).toHaveBeenCalledTimes(8);
    expect(aiUsage.checkAndConsume).toHaveBeenCalledTimes(1);
    expect(aiUsage.refundAiCall).toHaveBeenCalledTimes(1);
    expect(res.body.remaining).toBe(10);
    expectEveryDayOnTarget(res.body.plan, 2050);
  });

  it('a day that recovers on its one retry still serves the AI week with no refund', async () => {
    const aiUsage = require('./lib/ai-usage');
    aiUsage.refundAiCall.mockClear();
    let hits = 0;
    aiClient.chatJson.mockImplementation(async (opts) => {
      if (/for Sunday only/.test(opts.messages[0].content) && hits++ === 0) return { ok: false, error: 'provider_error', status: 429 };
      return { ok: true, provider: 'xai', data: aiPlan([500, 550, 700, 300]) };
    });
    const res = await post({ calories: 2050, protein: 120, days: 7 });
    expect(res.body.source).toBe('ai');
    expect(res.body.notice).toBeUndefined();
    expect(hits).toBe(2);
    expect(aiUsage.refundAiCall).not.toHaveBeenCalled();
  });

  it('with no AI configured it still returns a built plan', async () => {
    aiClient.hasProvider.mockReturnValue(false);
    const res = await post({ calories: 1800, protein: 130, days: 5 });
    expect(res.status).toBe(200);
    expect(aiClient.chatJson).not.toHaveBeenCalled();
    expectEveryDayOnTarget(res.body.plan, 1800, 5);
  });

  it('rejects silly targets with a 400', async () => {
    expect((await post({ calories: 300 })).status).toBe(400);
    expect((await post({ calories: 2000, days: 30 })).status).toBe(400);
    expect((await post({ calories: 'abc' })).status).toBe(400);
  });
});

describe('shopping list aggregation', () => {
  it('sums the same item and unit across the week, with g+kg and ml+L combined', () => {
    const plan = { days: [
      { meals: { breakfast: { ingredients: [{ item: 'Eggs', qty: '3 large' }, { item: 'Milk', qty: '250ml' }, { item: 'Rolled oats', qty: '60g' }] } } },
      { meals: { breakfast: { ingredients: [{ item: 'Egg', qty: '2 large' }, { item: 'Milk', qty: '1L' }, { item: 'Rolled oats', qty: '0.5kg' }] },
        dinner: { ingredients: [{ item: 'Tomatoes', qty: '2' }, { item: 'Tomato', qty: '1' }, { item: 'Salt', qty: 'pinch' }] } } },
    ] };
    const byName = Object.fromEntries(engine.aggregateShoppingList(plan).map((i) => [i.name, i]));
    expect(byName.Eggs.qty).toBe('5 large');
    expect(byName.Milk.qty).toBe('1.25 L');
    expect(byName['Rolled oats'].qty).toBe('560 g');
    expect(byName.Tomatoes.qty).toBe('3');
    expect(byName.Salt.qty).toBe('for 1 meal');
    expect(Object.keys(byName)).toHaveLength(5);
  });

  it('a built 7-day plan gives one line per ingredient with the week\'s total', () => {
    const plan = engine.buildPlan({ calories: 2100, protein: 150, days: 7 });
    const list = engine.aggregateShoppingList(plan);
    const names = list.map((i) => i.name);
    expect(new Set(names).size).toBe(names.length);
    let chickenGrams = 0;
    for (const d of plan.days) for (const s of engine.SLOTS) for (const ing of d.meals[s].ingredients) if (ing.item === 'Chicken breast') chickenGrams += parseInt(ing.qty, 10);
    expect(list.find((i) => i.name === 'Chicken breast').amounts.g).toBe(chickenGrams);
  });

  it('POST /api/meal-plan/shopping returns the combined list for a plan', async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';
    const token = jwt.sign({ userId: 'u1' }, process.env.JWT_SECRET);
    const app = express();
    app.use(express.json());
    app.use('/api/meal-plan', require('./meal-planner'));
    const plan = engine.buildPlan({ calories: 2100, protein: 150, days: 7 });
    const res = await request(app).post('/api/meal-plan/shopping').set('Authorization', `Bearer ${token}`).send({ plan });
    expect(res.status).toBe(200);
    expect(res.body.list.itemCount).toBe(engine.aggregateShoppingList(plan).length);
    const chicken = res.body.list.items.find((i) => i.name === 'Chicken breast');
    expect(chicken.qty).toMatch(/^\d+(\.\d+)? (g|kg)$/);
    expect(chicken.aisle).toBe('Meat & Seafood');
  });
});

describe('Elite QA #88 r1 fixes', () => {
  const aiUsage = require('./lib/ai-usage');
  const fs = require('fs');

  it('M4: a meal whose macros do not back up its calories (4P+4C+9F, ±15%) rejects the plan', () => {
    const lying = aiPlan([500, 500, 500, 500]);
    for (const d of lying.days) for (const k of engine.SLOTS) Object.assign(d.meals[k], { protein: 5, carbs: 10, fat: 2 });
    expect(engine.normaliseAiPlan(lying, { calories: 2000, days: 7 })).toEqual({ ok: false, reason: 'meal_macros_mismatch' });
    // 1800 kcal "from" 150 g chicken (about 46 g protein, 5 g fat).
    const chicken = aiPlan([450, 450, 450, 450]);
    Object.assign(chicken.days[2].meals.dinner, { calories: 1800, protein: 46, carbs: 0, fat: 5 });
    expect(engine.normaliseAiPlan(chicken, { calories: 2100, days: 7 }).reason).toBe('meal_macros_mismatch');
  });

  it('M4: a mismatched AI plan falls back through the route', async () => {
    const lying = aiPlan([500, 500, 500, 500]);
    for (const d of lying.days) for (const k of engine.SLOTS) Object.assign(d.meals[k], { protein: 5, carbs: 10, fat: 2 });
    const r = await engine.generatePlan({ calories: 2000, protein: 120, days: 7 }, { callAi: async () => ({ ok: true, data: lying }) });
    expect(r.attempts).toEqual(['meal_macros_mismatch', 'meal_macros_mismatch']);
    expect(r.source).toBe('builder');
  });

  it('S1: non-numeric or non-positive meal values reject the plan instead of dropping the meal', () => {
    for (const bad of ['500 kcal', 'abc', NaN, -5, 0, null, '']) {
      const p = aiPlan([500, 550, 700, 300]);
      p.days[1].meals.snack.calories = bad;
      const r = engine.normaliseAiPlan(p, { calories: 2050, days: 7 });
      expect(r.ok).toBe(false);
      expect(r.reason).toBe('day_2_snack_bad_calories');
    }
    const p = aiPlan([500, 550, 700, 300]);
    p.days[0].meals.lunch.protein = 'lots';
    expect(engine.normaliseAiPlan(p, { calories: 2050, days: 7 }).reason).toBe('day_1_lunch_bad_protein');
    const ok = aiPlan([500, 550, 700, 300]);
    ok.days[0].meals.lunch.calories = '550';
    expect(engine.normaliseAiPlan(ok, { calories: 2050, days: 7 }).ok).toBe(true);
  });

  it('S2: a builder plan is disclosed and the AI credit is refunded', async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';
    const app = express();
    app.use(express.json());
    app.use('/api/meal-plan', require('./meal-planner'));
    aiClient.hasProvider.mockReturnValue(true);
    aiClient.chatJson.mockResolvedValue({ ok: false, error: 'provider_error' });
    aiUsage.refundAiCall.mockClear();
    const res = await request(app).post('/api/meal-plan/generate').set('Authorization', `Bearer ${jwt.sign({ userId: 'u1' }, process.env.JWT_SECRET)}`).send({ calories: 2000, protein: 120 });
    expect(res.body.source).toBe('builder');
    expect(res.body.notice).toBe("The AI didn't answer, so this plan was built from our food database to your targets. It didn't use an AI credit.");
    expect(aiUsage.refundAiCall).toHaveBeenCalledWith({ allowed: true, remaining: 9 }, { userId: 'u1', feature: 'meal_plan' });
    expect(res.body.remaining).toBe(10);
    const html = fs.readFileSync('public/app.html', 'utf8');
    expect(html).toContain("S_activePlan.notice = r.notice || '';");
    expect(html).toContain("const noticeLines = [plan.notice, ...(plan.notes || [])].filter(Boolean);");
    aiClient.chatJson.mockReset();
  });

  it('S2: an AI plan does not refund', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/meal-plan', require('./meal-planner'));
    aiClient.chatJson.mockResolvedValue({ ok: true, provider: 'xai', data: aiPlan([500, 550, 700, 300]) });
    aiUsage.refundAiCall.mockClear();
    const res = await request(app).post('/api/meal-plan/generate').set('Authorization', `Bearer ${jwt.sign({ userId: 'u1' }, process.env.JWT_SECRET)}`).send({ calories: 2050, protein: 120 });
    expect(res.body.source).toBe('ai');
    expect(res.body.notice).toBeUndefined();
    expect(aiUsage.refundAiCall).not.toHaveBeenCalled();
    aiClient.chatJson.mockReset();
  });

  it('S3: the builder meets a high protein target (QA cases 1500/150 and 2000/180)', () => {
    for (const [calories, protein] of [[1500, 150], [2000, 180], [2600, 200]]) {
      const plan = engine.buildPlan({ calories, protein, days: 7 });
      expectEveryDayOnTarget(plan, calories);
      expect(plan.avgDailyProtein).toBeGreaterThanOrEqual(protein * 0.9);
      expect(plan.notes).toBeUndefined();
    }
  });

  it('S3: low carb picks lower-carb meals; an unmet protein target is told to the user', () => {
    const base = engine.buildPlan({ calories: 2000, protein: 100, days: 7 });
    const low = engine.buildPlan({ calories: 2000, protein: 100, days: 7, dietary: ['low carb'] });
    const carbs = (p) => p.days.reduce((n, d) => n + d.dailyTotals.carbs, 0);
    expect(carbs(low)).toBeLessThan(carbs(base) * 0.85);
    // Plant proteins now reach 150 g on 2000 kcal, so no note; an impossible target still gets one.
    const vegan = engine.buildPlan({ calories: 2000, protein: 150, days: 7, dietary: ['vegan'] });
    expect(Math.abs(vegan.avgDailyProtein - 150)).toBeLessThanOrEqual(15);
    expect(vegan.notes).toBeUndefined();
    const short = engine.buildPlan({ calories: 1500, protein: 300, days: 7, dietary: ['vegan'] });
    expect(short.notes[0]).toMatch(/^Protein averages \d+ g a day against your 300 g target\. Tofu, tempeh or legumes would close the gap\.$/);
  });

  it('S4: diet names are normalised, and vegan excludes meat, fish, dairy and eggs', () => {
    expect(engine.normaliseDiet(['Gluten-Free', 'dairy_free', ' VEGAN ', 'gluten free'])).toEqual(['gluten free', 'dairy free', 'vegan']);
    const gfdf = JSON.stringify(engine.buildPlan({ calories: 2100, protein: 120, days: 7, dietary: ['gluten-free', 'dairy-free'] })).toLowerCase();
    for (const banned of ['bread', 'pasta', 'oats', 'greek yoghurt', 'skim milk', 'whey', 'ricotta', 'cottage']) expect(gfdf).not.toContain(banned);
    const vegan = engine.buildPlan({ calories: 2100, protein: 80, days: 7, dietary: ['vegan'] });
    expectEveryDayOnTarget(vegan, 2100);
    const text = JSON.stringify(vegan).toLowerCase();
    for (const banned of ['chicken', 'beef', 'salmon', 'tuna', 'barramundi', 'egg', 'greek yoghurt', 'whey', 'cheese', 'ricotta', 'skim milk']) expect(text).not.toContain(banned);
    for (const t of engine.TEMPLATES) {
      if (t.items.some(([f]) => /^Egg/.test(f))) expect(t.flags).toContain('eggs');
    }
  });

  it('S5: fractions in quantities scale and add up', () => {
    expect(engine.scaleQty('1/2 cup', 1.5)).toBe('0.75 cup');
    expect(engine.scaleQty('1 1/2 cups', 2)).toBe('3 cups');
    expect(engine.scaleQty('½ cup', 2)).toBe('1 cup');
    expect(engine.scaleQty('2 large', 1.4)).toBe('3 large');
    expect(engine.parseQty('1½ cups')).toEqual({ family: 'count:cup', amount: 1.5 });
    expect(engine.parseQty('1/0 cup')).toBeNull();
    const list = engine.aggregateShoppingList({ days: [{ meals: { lunch: { ingredients: [{ item: 'Peas', qty: '1/2 cup' }, { item: 'Peas', qty: '1 1/2 cups' }, { item: 'Peas', qty: '¾ cup' }] } } }] });
    expect(list).toEqual([{ name: 'Peas', qty: '2.75 cups', amounts: { 'count:cup': 2.8 }, meals: 3 }]);
  });

  it('L2: raw/uncooked/dry stay separate from the cooked item', () => {
    const list = engine.aggregateShoppingList({ days: [{ meals: { lunch: { ingredients: [{ item: 'Rice (uncooked)', qty: '100g' }, { item: 'Rice', qty: '200g' }, { item: 'Rice (uncooked)', qty: '50g' }] } } }] });
    expect(list.map((i) => `${i.name}: ${i.qty}`)).toEqual(['Rice: 200 g', 'Rice (uncooked): 150 g']);
  });

  it('L3: a timed-out attempt aborts the AI request', async () => {
    let seen;
    const callAi = jest.fn((attempt, signal) => { seen = signal; return new Promise(() => {}); });
    await engine.generatePlan({ calories: 2000, protein: 120, days: 7 }, { callAi, budgetMs: 300, attemptMs: 100 });
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(seen.aborted).toBe(true);
  });

  it('L4: the builder closes the rounding gap on the biggest dinner ingredient', () => {
    // Without the dinner adjustment, rounding every ingredient to 5 g leaves
    // some days tens of kcal off; with it every day is within 1%.
    for (const calories of [1333, 1777, 2222, 3111, 4321]) {
      const plan = engine.buildPlan({ calories, protein: 100, days: 7 });
      for (const d of plan.days) expect(Math.abs(d.dailyTotals.calories - calories)).toBeLessThanOrEqual(calories * 0.01);
    }
    expect(engine.buildPlan({ calories: 2000, protein: 100, days: 3 }).summary).toBe('3 days at about 2000 kcal a day, built from everyday foods.');
  });

  it('M3: no store names, prices or budget figures in the plan, prompt or list', async () => {
    const src = fs.readFileSync('meal-planner.js', 'utf8');
    expect(src).not.toMatch(/woolworths|coles|woolies|price:|weeklyBudgetEst|grocery budget|AUD|\$\{budget\}/i);
    const coachPrompts = fs.readFileSync('api_server.js', 'utf8').match(/nutrition: '[^']*'/g) || [];
    expect(coachPrompts.length).toBeGreaterThan(0);
    for (const p of coachPrompts) expect(p).not.toMatch(/woolworths|coles|woolies|aldi|\biga\b|costco/i);
    const app = fs.readFileSync('public/app.html', 'utf8');
    expect(app).not.toMatch(/wooliesUrl|colesUrl|weeklyBudgetEst|Est\. Budget/);
    const p = aiPlan([500, 550, 700, 300]);
    p.weeklyBudgetEst = 9999;
    p.priceTotal = 123;
    const r = engine.normaliseAiPlan(p, { calories: 2050, days: 7 });
    expect(JSON.stringify(r.plan)).not.toMatch(/9999|weeklyBudgetEst|priceTotal/);
    const appSrv = express();
    appSrv.use(express.json());
    appSrv.use('/api/meal-plan', require('./meal-planner'));
    const res = await request(appSrv).post('/api/meal-plan/shopping').set('Authorization', `Bearer ${jwt.sign({ userId: 'u1' }, process.env.JWT_SECRET)}`).send({ plan: engine.buildPlan({ calories: 2000, protein: 120, days: 7 }) });
    expect(JSON.stringify(res.body)).not.toMatch(/woolworths|coles|price|Url/i);
  });
});

describe('Elite QA #88 r2 S2: macro check boundary (4P+4C+9F within ±15% kept, up to 35% repaired)', () => {
  // One dinner at 1000 kcal whose macros add to `ratio` x 1000; every other meal is exact.
  const exact = (cal) => ({ protein: cal / 16, carbs: (cal - 4 * (cal / 16) - 9 * (cal / 40)) / 4, fat: cal / 40 });
  const planWith = (ratio) => {
    const p = aiPlan([500, 500, 1000, 500]);
    for (const d of p.days) for (const k of engine.SLOTS) Object.assign(d.meals[k], exact(d.meals[k].calories));
    const kcal = 1000 * ratio;
    Object.assign(p.days[3].meals.dinner, { calories: 1000, protein: 50, fat: 30, carbs: (kcal - 200 - 270) / 4 });
    return p;
  };
  it.each([1.0, 1.14, 0.86, 1.149, 0.851])('macros at %sx calories pass', (ratio) => {
    expect(engine.normaliseAiPlan(planWith(ratio), { calories: 2500, days: 7 }).ok).toBe(true);
  });
  // Train 2: a slight miss (past 15%, up to 35%) is repaired from the macros, not a reason to drop the week.
  it.each([1.16, 0.84, 1.151, 0.849, 1.3, 0.7])('macros at %sx calories are repaired: calories recomputed from the macros', (ratio) => {
    const r = engine.normaliseAiPlan(planWith(ratio), { calories: 2500, days: 7 });
    expect(r.ok).toBe(true);
    expect(r.repairedMeals).toBe(1);
    expect(engine.everyDayOnTarget(r.plan, 2500)).toBe(true);
  });
  it.each([1.5, 0.5, 2])('macros at %sx calories are too far off to trust -> meal_macros_mismatch', (ratio) => {
    expect(engine.normaliseAiPlan(planWith(ratio), { calories: 2500, days: 7 })).toEqual({ ok: false, reason: 'meal_macros_mismatch' });
  });
});

describe('builder lands every day within ±5% for every diet, style and target', () => {
  const TARGETS = [[1500, 100], [1600, 110], [1800, 90], [2000, 150], [2400, 160], [2850, 140], [3000, 200]];
  const DIETS = ['vegetarian', 'vegan', 'pescatarian', 'gluten free', 'dairy free', 'nut free', 'egg free'];
  const STYLES = [[], ['high protein'], ['low carb']];
  const combos = STYLES.flatMap((s) => [s, ...DIETS.map((d) => [...s, d])]);

  test('BUILD_DAY_PASSES stays above 200 so hard days can finish', () => {
    expect(engine.BUILD_DAY_PASSES).toBeGreaterThan(200);
  });

  // Behaviour, not the constant: 4200 kcal / 40 g gluten free starts ~200 g over on protein and
  // needs about 300 passes of 5 g trims. Capped at 200 it is left far short; at the default it lands.
  test('the pass cap: a 300-pass day lands at the default cap and misses at 200', () => {
    const opts = { calories: 4200, protein: 40, dietary: ['gluten free'] };
    const full = engine.buildDay(0, opts, new Map());
    expect(full.passes).toBeGreaterThan(200);
    expect(full.passes).toBeLessThanOrEqual(engine.BUILD_DAY_PASSES);
    expect(Math.abs(full.dailyTotals.calories - 4200)).toBeLessThanOrEqual(4200 * 0.005);
    expect(full.dailyTotals.protein).toBeLessThanOrEqual(40);
    const capped = engine.buildDay(0, opts, new Map(), { maxPasses: 200 });
    expect(capped.passes).toBe(200);
    expect(within5(capped.dailyTotals.calories, 4200)).toBe(false);
    // The cap is a hard stop.
    expect(engine.buildDay(0, opts, new Map(), { maxPasses: 3 }).passes).toBe(3);
  });

  test('early exit: a day already in the 0.5% band with protein at or under target is left alone', () => {
    let inBand = 0;
    for (const [calories, protein] of [[2000, 100], [2500, 140], [1800, 120], [3000, 160]]) {
      for (const dietary of [[], ['low carb'], ['vegan']]) {
        const plan = engine.buildPlan({ calories, protein, days: 7, dietary });
        for (const d of plan.days) {
          if (d.passes === 0) inBand += 1;
          // Whatever the pass count, a settled day sits in the band it exits on.
          expect(Math.abs(d.dailyTotals.calories - calories)).toBeLessThanOrEqual(calories * 0.005 + 1);
        }
      }
    }
    expect(inBand).toBeGreaterThan(0);
    // Built twice, a day is identical: the exit leaves it rather than nudging it 5 g at a time.
    const a = engine.buildDay(2, { calories: 2000, protein: 100, dietary: [] }, new Map());
    const b = engine.buildDay(2, { calories: 2000, protein: 100, dietary: [] }, new Map(), { maxPasses: a.passes + 50 });
    expect(b.dailyTotals).toEqual(a.dailyTotals);
    expect(b.passes).toBe(a.passes);
  });

  // EQA #132 r1 M: every low carb day across the targets QA sweeps is under 26% carbs.
  test('low carb: every day in the sweep is under 26% of calories from carbs', () => {
    const shares = [];
    for (let calories = 1200; calories <= 4200; calories += 300) {
      for (let protein = 60; protein <= 260; protein += 40) {
        if (protein * 4 > calories * 0.45) continue;
        const plan = engine.buildPlan({ calories, protein, days: 7, dietary: ['low carb'] });
        for (const d of plan.days) {
          shares.push((4 * d.dailyTotals.carbs) / d.dailyTotals.calories);
          expect(within5(d.dailyTotals.calories, calories)).toBe(true);
          expect(d.dailyTotals.protein).toBeLessThanOrEqual(protein);
          expect(d.dailyTotals.protein).toBeGreaterThanOrEqual(protein * 0.9);
        }
      }
    }
    expect(engine.LOW_CARB_SHARE).toBe(0.26);
    expect(Math.max(...shares)).toBeLessThan(0.26);
    expect(shares.reduce((a, b) => a + b, 0) / shares.length).toBeLessThan(0.23);
    // Trimmed to 22%; the fat-first top-up keeps settling from adding carbs back (22.6% without it).
    expect(Math.max(...shares)).toBeLessThanOrEqual(0.225);
    for (const d of engine.buildPlan({ calories: 4200, protein: 200, days: 7, dietary: ['low carb'] }).days) {
      expect((4 * d.dailyTotals.carbs) / d.dailyTotals.calories).toBeLessThanOrEqual(0.225);
    }
  });

  test('low carb is under 26% with no protein target too, and with other diet filters', () => {
    for (const dietary of [['low carb'], ['low carb', 'vegetarian'], ['low carb', 'dairy free']]) {
      for (const protein of [undefined, 100]) {
        const plan = engine.buildPlan({ calories: 2250, protein, days: 7, dietary });
        for (const d of plan.days) expect([dietary.join('+'), protein, (4 * d.dailyTotals.carbs) / d.dailyTotals.calories < 0.26]).toEqual([dietary.join('+'), protein, true]);
      }
    }
  });

  // Pins the low-carb top-up weights (fat +9, carbs -32, protein -8 per kcal) and the default.
  test('topUpScore weights', () => {
    const f = { cal: 100, p: 2, c: 3, f: 4 };
    expect(engine.topUpScore(f, true)).toBeCloseTo((36 - 96 - 16) / 100, 10);
    expect(engine.topUpScore({ cal: 100, p: 0, c: 0, f: 1 }, true)).toBeCloseTo(0.09, 10);
    expect(engine.topUpScore({ cal: 100, p: 0, c: 1, f: 0 }, true)).toBeCloseTo(-0.32, 10);
    expect(engine.topUpScore({ cal: 100, p: 1, c: 0, f: 0 }, true)).toBeCloseTo(-0.08, 10);
    expect(engine.topUpScore({ cal: 200, p: 0, c: 0, f: 2 }, true)).toBeCloseTo(0.09, 10);
    expect(engine.topUpScore(f, false)).toBeCloseTo(-0.02, 10);
    expect(engine.topUpScore({ cal: 200, p: 10, c: 9, f: 9 }, false)).toBeCloseTo(-0.05, 10);
  });

  test('trimCarbs swaps starch for fat calorie for calorie and puts the protein back', () => {
    const picked = {
      breakfast: { name: 'b', items: [['Rolled oats (dry)', 80], ['Banana', 120]] },
      lunch: { name: 'l', items: [['Chicken breast (raw)', 150], ['White rice (cooked)', 250]] },
      dinner: { name: 'd', items: [['Salmon fillet', 150], ['White potato (boiled)', 300]] },
      snack: { name: 's', items: [['Apple', 150]] },
    };
    const before = JSON.parse(JSON.stringify(picked));
    const totals = () => {
      const t = { calories: 0, protein: 0, carbs: 0 };
      for (const s of Object.keys(picked)) for (const [n, g] of picked[s].items) {
        const food = FOOD_DB.find((x) => x.name === n);
        t.calories += (food.cal * g) / 100; t.protein += (food.p * g) / 100; t.carbs += (food.c * g) / 100;
      }
      return t;
    };
    const t0 = totals();
    engine.trimCarbs(picked, 0.22, totals);
    const t1 = totals();
    expect((4 * t1.carbs) / t1.calories).toBeLessThanOrEqual(0.22);
    expect(Math.abs(t1.calories - t0.calories)).toBeLessThan(t0.calories * 0.02);
    expect(Math.abs(t1.protein - t0.protein)).toBeLessThan(3);
    expect(picked.dinner.items.some(([n]) => n === 'Olive oil')).toBe(true);
    // Plain starch goes before protein-bearing carbs: the rice is cut, the lentils are kept.
    const mixed = { breakfast: { items: [['Eggs (whole)', 100]] }, lunch: { items: [['Lentils (cooked)', 300], ['White rice (cooked)', 200], ['Chicken breast (raw)', 100]] }, dinner: { items: [['Salmon fillet', 100]] }, snack: { items: [['Almonds', 20]] } };
    const mt = () => {
      const t = { calories: 0, protein: 0, carbs: 0 };
      for (const sl of Object.keys(mixed)) for (const [n, g] of mixed[sl].items) {
        const food = FOOD_DB.find((x) => x.name === n);
        t.calories += (food.cal * g) / 100; t.protein += (food.p * g) / 100; t.carbs += (food.c * g) / 100;
      }
      return t;
    };
    const share0 = (4 * mt().carbs) / mt().calories;
    expect(share0).toBeGreaterThan(0.3);
    engine.trimCarbs(mixed, 0.3, mt);
    expect(mixed.lunch.items[0]).toEqual(['Lentils (cooked)', 300]);
    expect(mixed.lunch.items[1][1]).toBeLessThan(200);
    // Nothing to trim: left exactly as it was.
    const lean = { breakfast: { items: [['Eggs (whole)', 100]] }, lunch: { items: [['Chicken breast (raw)', 100]] }, dinner: { items: [['Salmon fillet', 100]] }, snack: { items: [['Almonds', 20]] } };
    const copy = JSON.parse(JSON.stringify(lean));
    engine.trimCarbs(lean, 0.22, () => ({ calories: 1000, protein: 50, carbs: 10 }));
    expect(lean).toEqual(copy);
    expect(picked.lunch.items[1][1]).toBeLessThan(before.lunch.items[1][1]);
  });

test('the low carb week at 2850 kcal / 140 g protein is on target (was 2625 kcal, 7.9% under)', () => {
    const plan = engine.buildPlan({ calories: 2850, protein: 140, days: 7, dietary: ['low carb'] });
    for (const d of plan.days) expect(within5(d.dailyTotals.calories, 2850)).toBe(true);
    expect(engine.everyDayOnTarget(plan, 2850)).toBe(true);
  });

  test('no target, diet or style combination has a day off target', () => {
    const off = [];
    for (const [calories, protein] of TARGETS) {
      for (const dietary of combos) {
        const plan = engine.buildPlan({ calories, protein, days: 7, dietary });
        for (const d of plan.days) {
          if (!within5(d.dailyTotals.calories, calories)) off.push(`${calories}/${protein} ${dietary.join('+') || 'none'} ${d.day} ${d.dailyTotals.calories}`);
        }
      }
    }
    expect(off).toEqual([]);
  });

  test('the #87 hero day (Wednesday at 2000/150) is unchanged', () => {
    const wed = engine.buildPlan({ calories: 2000, protein: 150, days: 7, dietary: [] }).days[2];
    expect(wed.day).toBe('Wednesday');
    expect(wed.dailyTotals).toMatchObject({ calories: 2005, protein: 148 });
  });
});

// Train 2: per-day fan-out, repair, and provider failover (stubbed, no network).

describe('per-day fan-out (requestWeekByDay)', () => {
  const input = { calories: 2100, protein: 160, days: 7, goal: 'maintain', dietary: [] };
  const okDay = (day) => ({ ok: true, provider: 'xai', data: { planName: 'AI plan', summary: 's', days: [aiDay(day, [420, 380, 520, 180])] } });
  const run = (callDay, extra = {}) => engine.requestWeekByDay(input, { callDay, deadlineMs: 39000, ...extra });

  it('assembles seven parallel one-day answers into a full week that passes the week check', async () => {
    const callDay = jest.fn(async ({ day }) => okDay(day));
    const r = await run(callDay);
    expect(r.ok).toBe(true);
    expect(r.data.days.map((d) => d.day)).toEqual(NAMES);
    expect(callDay).toHaveBeenCalledTimes(7);
    expect(callDay.mock.calls.every(([a]) => a.attempt === 1 && a.budgetMs > 38000)).toBe(true);
    expect(r.used.retries).toBe(0);
    const checked = engine.normaliseAiPlan(r.data, input);
    expect(checked.ok).toBe(true);
    expectEveryDayOnTarget(checked.plan, 2100);
  });

  it('retries only a missing day, once, and then serves the full week', async () => {
    const callDay = jest.fn(async ({ day, attempt }) => (day === 'Wednesday' && attempt === 1 ? { ok: true, provider: 'xai', data: { days: [] } } : okDay(day)));
    const r = await run(callDay);
    expect(r.ok).toBe(true);
    expect(callDay).toHaveBeenCalledTimes(8);
    const wed = callDay.mock.calls.map(([a]) => a).filter((a) => a.day === 'Wednesday');
    expect(wed.map((a) => a.attempt)).toEqual([1, 2]);
    expect(wed[1].reason).toBe('day_missing');
    expect(r.used.retries).toBe(1);
  });

  it('retries only a bad day, and a day that is still bad fails the whole week (never a partial AI week)', async () => {
    // Macros that cannot back the calories at all: not repairable.
    const broken = (day) => {
      const d = aiDay(day, [500, 500, 500, 500]);
      for (const m of Object.values(d.meals)) Object.assign(m, { protein: 1, carbs: 1, fat: 1 });
      return { ok: true, provider: 'xai', data: { days: [d] } };
    };
    const callDay = jest.fn(async ({ day }) => (day === 'Friday' ? broken(day) : okDay(day)));
    const r = await run(callDay);
    expect(r.ok).toBe(false);
    expect(r.data).toBeUndefined();
    const fri = callDay.mock.calls.map(([a]) => a).filter((a) => a.day === 'Friday');
    expect(fri.map((a) => a.attempt)).toEqual([1, 2]);
    expect(fri[1].reason).toBe('meal_macros_mismatch');
    expect(callDay).toHaveBeenCalledTimes(8);
  });

  it('a hung provider is cut at the deadline and the week fails fast', async () => {
    const callDay = jest.fn(() => new Promise(() => {}));
    const t0 = Date.now();
    const r = await engine.requestWeekByDay(input, { callDay, deadlineMs: 200, minCallMs: 50, minRetryMs: 80 });
    expect(r.ok).toBe(false);
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it('uses the injectable clock: no retry when it would not fit in what is left', async () => {
    let t = 0;
    const callDay = jest.fn(async ({ day, index }) => {
      if (index === 0) { t += 37000; return { ok: true, data: { days: [] } }; }
      return okDay(day);
    });
    const r = await run(callDay, { now: () => t });
    expect(r.ok).toBe(false);
    expect(callDay).toHaveBeenCalledTimes(7); // 2s left is under the 4s minimum: Monday is not retried
    expect(r.used.failed).toContain('Monday:no_time');
  });

  it('uses the injectable clock: a retry that fits is made', async () => {
    let t = 0;
    const callDay = jest.fn(async ({ day, index, attempt }) => {
      if (index === 0 && attempt === 1) { t += 10000; return { ok: false, error: 'timeout' }; }
      return okDay(day);
    });
    const r = await run(callDay, { now: () => t });
    expect(r.ok).toBe(true);
    expect(callDay).toHaveBeenCalledTimes(8);
    expect(callDay.mock.calls.find(([a]) => a.attempt === 2)[0].budgetMs).toBe(29000);
  });

  it('picks a day by name or position and never takes another weekday answer', () => {
    const week = aiPlan([420, 380, 520, 180]);
    expect(engine.pickPlanDay(week, 'Thursday', 3).day).toBe('Thursday');
    expect(engine.pickPlanDay({ days: [aiDay('Monday', [1, 1, 1, 1])] }, 'Tuesday', 1)).toBeNull();
    expect(engine.pickPlanDay({ days: [{ meals: aiDay('x', [1, 1, 1, 1]).meals }] }, 'Tuesday', 1).day).toBe('Tuesday');
    expect(engine.pickPlanDay(null, 'Monday', 0)).toBeNull();
  });
});

describe('normaliseAiPlan repairs calories from macros instead of rejecting the week', () => {
  const input = { calories: 2000, protein: 140, days: 1 };
  const meal = (name, calories, protein, carbs, fat) => ({ name, calories, protein, carbs, fat, ingredients: [{ item: 'Chicken breast', qty: '150g' }] });
  const day = (breakfast) => ({ days: [{ day: 'Monday', meals: {
    breakfast,
    lunch: meal('L', 600, 40, 60, 23),
    dinner: meal('D', 700, 50, 60, 28),
    snack: meal('S', 330, 20, 30, 10),
  } }] });

  it('a meal about 26% over its macros gets calories recomputed (4P + 4C + 9F), and the week is kept', () => {
    const r = engine.normaliseAiPlan(day(meal('B', 500, 30, 40, 10)), input); // macros give 370
    expect(r.ok).toBe(true);
    expect(r.repairedMeals).toBe(1);
    expect(r.plan.days[0].meals.breakfast.calories).toBe(370);
    expect(r.plan.days[0].dailyTotals.calories).toBe(2000);
  });

  it('a meal inside the 15% tolerance is left exactly as the AI wrote it', () => {
    const r = engine.normaliseAiPlan(day(meal('B', 400, 30, 40, 10)), input); // macros 370, 7.5% off
    expect(r.ok).toBe(true);
    expect(r.repairedMeals).toBe(0);
    expect(r.plan.days[0].meals.breakfast.calories).toBe(400);
  });

  it('macros that cannot back the calories at all still reject (not a slight miss)', () => {
    expect(engine.normaliseAiPlan(day(meal('B', 500, 5, 5, 5)), input)).toEqual({ ok: false, reason: 'meal_macros_mismatch' });
    expect(engine.normaliseAiPlan(day(meal('B', 500, 0, 0, 0)), input)).toEqual({ ok: false, reason: 'meal_macros_mismatch' });
  });

  it('a negative or missing number is still rejected', () => {
    expect(engine.normaliseAiPlan(day(meal('B', 500, -1, 40, 10)), input).ok).toBe(false);
    expect(engine.normaliseAiPlan(day({ ...meal('B', 500, 30, 40, 10), carbs: undefined }), input).ok).toBe(false);
  });
});

describe('provider failover inside the budget (real ai-client, stubbed https, fake timers)', () => {
  const ENV = { ...process.env };
  let hosts;
  let bodies;
  let httpsSpy;

  function installHttps(handlers) {
    const https = require('https');
    hosts = [];
    bodies = {};
    httpsSpy = jest.spyOn(https, 'request').mockImplementation((opts, cb) => {
      hosts.push(opts.hostname);
      const req = {
        on() { return req; },
        write(body) { bodies[opts.hostname] = body; },
        end() {
          const out = handlers[opts.hostname];
          if (!out) return; // hangs: nothing ever comes back
          const res = {
            statusCode: out.status,
            on(event, fn) {
              if (event === 'data') fn(Buffer.from(JSON.stringify(out.body || {})));
              if (event === 'end') fn();
            },
          };
          cb(res);
        },
        destroy() {},
        setTimeout() {},
      };
      return req;
    });
  }

  const dayJson = JSON.stringify({ days: [aiDay('Monday', [420, 380, 520, 180])] });
  const anthropicOk = { status: 200, body: { content: [{ text: dayJson }], usage: { input_tokens: 5, output_tokens: 7 } } };
  const plan = (real, extra) => real.chatJson({ messages: [{ role: 'user', content: 'x' }], route: '/meal-plan/generate', maxTokens: 1280, ...extra });

  beforeEach(() => {
    jest.useFakeTimers();
    for (const k of ['XAI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GROK_CHAT_MODEL']) delete process.env[k];
    process.env.XAI_API_KEY = 'xai-test-key';
    process.env.ANTHROPIC_API_KEY = 'ant-test-key';
  });
  afterEach(() => {
    jest.useRealTimers();
    if (httpsSpy) httpsSpy.mockRestore();
    process.env = { ...ENV };
  });

  it('a hung xAI fails over to the next provider after its 13s cap, well inside the 45s budget', async () => {
    const real = jest.requireActual('./lib/ai-client');
    installHttps({ 'api.anthropic.com': anthropicOk }); // api.x.ai hangs
    const started = Date.now();
    const pending = plan(real, { budgetMs: 38000, timeoutMs: 13000, providerTimeoutMs: 13000 });
    await jest.advanceTimersByTimeAsync(12999);
    expect(hosts).toEqual(['api.x.ai']);
    await jest.advanceTimersByTimeAsync(1);
    const r = await pending;
    expect(r.ok).toBe(true);
    expect(r.provider).toBe('anthropic');
    expect(hosts).toEqual(['api.x.ai', 'api.anthropic.com']);
    expect(Date.now() - started).toBe(13000);
    expect(r.data.days[0].day).toBe('Monday');
  });

  it('without the new options a hung first provider keeps the old 20s behaviour', async () => {
    const real = jest.requireActual('./lib/ai-client');
    installHttps({ 'api.anthropic.com': anthropicOk });
    const pending = real.chatJson({ messages: [{ role: 'user', content: 'x' }], route: '/ai/chat' });
    await jest.advanceTimersByTimeAsync(19999);
    expect(hosts).toEqual(['api.x.ai']);
    await jest.advanceTimersByTimeAsync(1);
    expect((await pending).provider).toBe('anthropic');
  });

  it('every provider hanging ends inside the budget with a failure, so the route can serve the builder', async () => {
    const real = jest.requireActual('./lib/ai-client');
    installHttps({}); // everything hangs
    const started = Date.now();
    const pending = plan(real, { budgetMs: 20000, timeoutMs: 13000, providerTimeoutMs: 13000 });
    await jest.advanceTimersByTimeAsync(20000);
    const r = await pending;
    expect(r.ok).toBe(false);
    expect(Date.now() - started).toBeLessThanOrEqual(20000);
  });

  it('reasoning_effort none is sent for the meal-plan route on grok-4.3 and grok-4.3-latest only', async () => {
    const real = jest.requireActual('./lib/ai-client');
    const xaiOk = { status: 200, body: { choices: [{ message: { content: dayJson } }] } };
    const sent = async (model, route) => {
      if (model) process.env.GROK_CHAT_MODEL = model; else delete process.env.GROK_CHAT_MODEL;
      installHttps({ 'api.x.ai': xaiOk });
      let adapter;
      jest.isolateModules(() => {
        jest.dontMock('./lib/ai-client');
        adapter = require('./lib/meal-plan-ai');
      });
      await adapter.chatJson({ messages: [{ role: 'user', content: 'x' }], route });
      return JSON.parse(bodies['api.x.ai']);
    };
    expect((await sent(undefined, '/meal-plan/generate')).reasoning_effort).toBe('none');
    expect((await sent('grok-4.3', '/meal-plan/generate')).reasoning_effort).toBe('none');
    expect((await sent('grok-4.3-latest', '/meal-plan/generate')).reasoning_effort).toBe('none');
    expect('reasoning_effort' in (await sent('grok-4.3-fast', '/meal-plan/generate'))).toBe(false);
    expect('reasoning_effort' in (await sent('grok-3', '/meal-plan/generate'))).toBe(false);
    // Other callers keep the model's own reasoning.
    expect('reasoning_effort' in (await sent('grok-4.3', '/ai/workout-plan'))).toBe(false);
    expect('reasoning_effort' in (await sent('grok-4.3', '/ai/chat'))).toBe(false);
    expect('reasoning_effort' in (await sent('grok-4.3', undefined))).toBe(false);
  });

  it('a concurrent non meal-plan xAI chat call does not get reasoning_effort while a meal-plan call is in flight', async () => {
    const https = require('https');
    const xaiBody = JSON.stringify({ choices: [{ message: { content: dayJson } }] });
    const sentBodies = [];
    const pendingEnds = [];
    httpsSpy = jest.spyOn(https, 'request').mockImplementation((opts, cb) => {
      const entry = { body: null };
      sentBodies.push(entry);
      const req = {
        on() { return req; },
        write(body) { entry.body = body; },
        end(body) {
          if (body !== undefined && typeof body !== 'function') entry.body = body;
          pendingEnds.push(() => {
            cb({
              statusCode: 200,
              on(event, fn) {
                if (event === 'data') fn(Buffer.from(xaiBody));
                if (event === 'end') fn();
              },
            });
          });
        },
        destroy() {},
        setTimeout() {},
      };
      return req;
    });
    process.env.GROK_CHAT_MODEL = 'grok-4.3';
    let adapter;
    jest.isolateModules(() => {
      jest.dontMock('./lib/ai-client');
      adapter = require('./lib/meal-plan-ai');
    });
    const msgs = [{ role: 'user', content: 'x' }];
    const mealPlan = adapter.chatJson({ messages: msgs, route: '/meal-plan/generate' });
    await jest.advanceTimersByTimeAsync(0);
    const chat = adapter.chatJson({ messages: msgs, route: '/ai/chat' });
    await jest.advanceTimersByTimeAsync(0);
    expect(sentBodies.length).toBe(2);
    pendingEnds.forEach((fn) => fn());
    await mealPlan;
    await chat;
    const parsed = sentBodies.map((e) => JSON.parse(e.body));
    expect(parsed[0].reasoning_effort).toBe('none');
    expect('reasoning_effort' in parsed[1]).toBe(false);
  });
});
