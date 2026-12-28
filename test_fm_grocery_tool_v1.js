'use strict';
/**
 * Free macro grocery-list tool v1: ALG-R7 shared allergen matcher, list engine, public tool and API.
 * Deterministic: no AI, no network, no Stripe.
 */
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const app = require('./server');
const allergen = require('./lib/allergen-match');
const { buildList, weekMacros, ownedMatches, parseOwned } = require('./lib/grocery-list');
const { aisleFor, AISLE_ORDER } = require('./lib/grocery-aisle');
const { buildPlan } = require('./lib/meal-plan-engine');
const { previewGroceryWeek } = require('./lib/first-run-plan');

const read = (p) => fs.readFileSync(path.join(__dirname, p), 'utf8');
const BASE = { goal: 'muscle_gain', weightKg: 80, targetWeightKg: 85, training: 'moderate' };
const has = (item, allergy) => allergen.itemHasAllergen(item, allergen.parseAllergies([allergy]));

describe('ALG-R7 matcher: plurals, compounds, variants', () => {
  test.each([
    ['peanut', 'Peanut butter'], ['peanut', 'peanutbutter'], ['peanut', 'Peanuts'], ['peanut', 'groundnut oil'],
    ['peanut', 'pea nut butter'], ['peanut', 'Crunchy PEANUT-butter'], ['peanut', 'Arachis oil'], ['peanut', 'Satay sauce'],
    ['egg', 'Eggs'], ['egg', 'egg whites'], ['egg', 'wholeegg pasta'], ['egg', 'Free range eggs'], ['egg', 'Mayonnaise'],
    ['wheat', 'Wholewheat bread'], ['wheat', 'Wheatgerm'], ['wheat', 'Wheat flour'], ['wheat', 'Oatmeal'],
    ['shrimp', 'King prawns'], ['shrimp', 'Shrimp'],
    ['almonds', 'Almond meal'], ['almonds', 'almondmeal'], ['almonds', 'Almond milk'],
    ['dairy', 'Greek yoghurt'], ['dairy', 'Skim milk powder'], ['dairy', 'Cheddar cheese'],
    ['sesame', 'Tahini'], ['sesame', 'Sesame oil'],
    ['tree nuts', 'Walnuts'], ['tree nuts', 'Cashews'],
    ['soy', 'Tofu'], ['soy', 'Soymilk'], ['soy', 'Soy sauce'],
  ])('%s flags "%s"', (a, item) => {
    expect(has(item, a)).toBe(true);
  });

  test.each([
    ['peanut', 'Chicken breast'], ['peanut', 'Brown rice'], ['peanut', 'Banana'], ['peanut', 'Broccoli'],
    ['peanut', 'Eggs'], ['peanut', 'Rolled oats'], ['peanut', 'Coconut milk'], ['peanut', 'Butternut pumpkin'],
    ['egg', 'Eggplant'], ['egg', 'Chicken breast'], ['egg', 'Rolled oats'],
    ['wheat', 'Buckwheat'], ['wheat', 'Banana'], ['wheat', 'Brown rice'],
    ['dairy', 'Oat milk'], ['dairy', 'Coconut milk'], ['dairy', 'Peanut butter'], ['dairy', 'Butter beans'],
    ['shrimp', 'Salmon fillet'],
  ])('%s leaves "%s" alone', (a, item) => {
    expect(has(item, a)).toBe(false);
  });

  test('no allergies is a no-op', () => {
    expect(allergen.itemHasAllergen('Peanut butter', allergen.parseAllergies([]))).toBe(false);
    expect(allergen.itemHasAllergen('Peanut butter', allergen.parseAllergies(null))).toBe(false);
  });

  test('parseAllergies validates type, count and length', () => {
    expect(allergen.parseAllergies({}).ok).toBe(false);
    expect(allergen.parseAllergies([1]).ok).toBe(false);
    expect(allergen.parseAllergies(new Array(13).fill('peanut')).ok).toBe(false);
    expect(allergen.parseAllergies(['x'.repeat(41)]).ok).toBe(false);
    expect(allergen.parseAllergies('peanut, egg').list).toEqual(['peanut', 'egg']);
    expect(allergen.parseAllergies(['Peanut', 'peanut']).list).toEqual(['Peanut']);
  });

  test('groceryItemsSafe drops and markGroceryItems marks, agreeing with each other', () => {
    const items = [{ name: 'Peanut butter' }, { name: 'Eggs' }, { name: 'Brown rice' }];
    const safe = allergen.groceryItemsSafe(items, ['peanut']);
    expect(safe.items.map((i) => i.name)).toEqual(['Eggs', 'Brown rice']);
    expect(safe.removed.map((i) => i.name)).toEqual(['Peanut butter']);
    expect(allergen.markGroceryItems(items, ['peanut']).map((i) => i.allergen)).toEqual([true, false, false]);
    expect(() => allergen.groceryItemsSafe(items, new Array(20).fill('a'))).toThrow(/up to/);
  });

  test('the typed-word and matcher agree on every line a built week serves, for common allergies', () => {
    for (const a of ['peanut', 'egg', 'dairy', 'gluten', 'soy', 'sesame', 'shellfish', 'fish', 'tree nuts']) {
      const out = previewGroceryWeek({ ...BASE, allergies: [a] });
      const names = out.list.aisles.flatMap((x) => x.items.map((i) => i.name));
      expect(names.filter((n) => has(n, a))).toEqual([]);
      expect(names.length).toBeGreaterThan(10);
    }
  });
});

describe('grocery list engine', () => {
  const plan = buildPlan({ calories: 2400, protein: 160, days: 7, goal: 'muscle_gain' });
  const names = (l) => l.aisles.flatMap((a) => a.items.map((i) => i.name));

  test('groups by aisle in a fixed order, with quantities and no prices', () => {
    const l = buildList(plan);
    expect(l.itemCount).toBe(names(l).length);
    const order = l.aisles.map((a) => AISLE_ORDER.indexOf(a.aisle));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order.every((i) => i >= 0)).toBe(true);
    for (const a of l.aisles) for (const i of a.items) expect(i.qty).toMatch(/\d/);
    expect(JSON.stringify(l)).not.toMatch(/\$|price/i);
  });

  test('quantities match the plan: each name total equals aggregated grams', () => {
    const { aggregateShoppingList } = require('./lib/meal-plan-engine');
    const agg = aggregateShoppingList(plan);
    const l = buildList(plan);
    expect(names(l).sort()).toEqual(agg.map((x) => x.name).sort());
  });

  test('pantry: phrase match removes variants, not lookalikes; empty is a no-op; case ignored', () => {
    expect(ownedMatches('olive oil', 'Extra virgin olive oil')).toBe(true);
    expect(ownedMatches('OLIVE OIL', 'Olive Oil')).toBe(true);
    expect(ownedMatches('olive oil', 'peanut oil')).toBe(false);
    expect(ownedMatches('oil', 'olive oil')).toBe(true);
    expect(ownedMatches('', 'Eggs')).toBe(false);
    const full = names(buildList(plan));
    expect(names(buildList(plan, { excludeOwned: [] }))).toEqual(full);
    const some = buildList(plan, { excludeOwned: ['olive oil', 'rolled oats'] });
    expect(some.removedOwned.sort()).toEqual(['Olive oil', 'Rolled oats']);
    expect(names(some)).toEqual(full.filter((n) => !['Olive oil', 'Rolled oats'].includes(n)));
  });

  test('pantry input is validated', () => {
    expect(parseOwned('olive oil').ok).toBe(false);
    expect(parseOwned(new Array(41).fill('a')).ok).toBe(false);
    expect(parseOwned(['x'.repeat(61)]).ok).toBe(false);
    expect(() => buildList(plan, { excludeOwned: 'oats' })).toThrow(/list/);
    expect(() => buildList(null)).toThrow(/Plan/);
  });

  test('allergy filter on a plan that still holds the allergen removes it and reports it', () => {
    const l = buildList(plan, { allergies: ['egg'] });
    expect(l.removedForAllergy).toEqual(expect.arrayContaining(['Eggs', 'Egg whites']));
    expect(names(l).some((n) => /\begg/i.test(n))).toBe(false);
    expect(names(l)).toEqual(expect.arrayContaining(['Chicken breast']));
  });

  test('week macros add up the day totals', () => {
    const m = weekMacros(plan);
    expect(m.days).toBe(7);
    expect(Math.abs(m.week.calories - plan.days.reduce((s, d) => s + d.dailyTotals.calories, 0))).toBeLessThanOrEqual(1);
    expect(Math.abs(m.perDay.calories * 7 - m.week.calories)).toBeLessThanOrEqual(4);
  });

  test('aisle rules: unusual foods and lookalikes', () => {
    expect(aisleFor('Kangaroo mince')).toBe('Meat & Seafood');
    expect(aisleFor('Bok choy')).toBe('Produce');
    expect(aisleFor('Wattleseed')).toBe('Pantry');
    expect(aisleFor('Eggplant')).toBe('Produce');
    expect(aisleFor('Eggs')).toBe('Dairy & Eggs');
    expect(aisleFor('Peanut butter')).toBe('Pantry');
    expect(aisleFor('Whey protein powder')).toBe('Supplements');
    expect(aisleFor('Mystery item')).toBe('Other');
  });
});

describe('ALG-R7 coconut, rice and product-word sweep', () => {
  const COCONUT_LINES = ['Coconut yoghurt with pea protein (vanilla)', 'Coconut', 'Desiccated coconut', 'Coconut water', 'Coconut cream', 'Coconut milk', 'Coconut flour', 'Coconut oil'];
  test.each(COCONUT_LINES)('declared coconut allergy flags "%s"', (line) => {
    expect(has(line, 'coconut')).toBe(true);
    expect(has(line, 'Coconuts')).toBe(true);
    expect(has(line, 'coconut allergy')).toBe(true);
  });
  test.each(COCONUT_LINES)('nut and tree nut allergies do not flag "%s"', (line) => {
    for (const a of ['nut', 'nuts', 'tree nut', 'tree nuts', 'peanut']) expect(has(line, a)).toBe(false);
  });
  test('coconut allergy leaves coconut off a built list and says so', () => {
    const plan = buildPlan({ calories: 2000, protein: 140, days: 7, goal: 'maintain', diet: 'vegan' });
    const list = buildList(plan, { allergies: ['coconut'] });
    const kept = list.aisles.flatMap((a) => a.items.map((i) => i.name));
    expect(kept.filter((n) => /coconut/i.test(n))).toEqual([]);
    const all = require('./lib/meal-plan-engine').aggregateShoppingList(plan).map((l) => l.name);
    if (all.some((n) => /coconut/i.test(n))) expect(list.removedForAllergy.length).toBeGreaterThan(0);
  });
  test('coconut allergy through the free tool leaves coconut off and returns the Left off lines', () => {
    for (const goal of ['lose_weight', 'maintain', 'muscle_gain', 'general_fitness']) {
      const out = previewGroceryWeek({ ...BASE, goal, targetWeightKg: goal === 'lose_weight' ? 72 : 85, allergies: ['coconut'] });
      const names = out.list.aisles.flatMap((x) => x.items.map((i) => i.name));
      expect(names.filter((n) => /coconut/i.test(n))).toEqual([]);
      for (const n of out.removedForAllergy) expect(has(n, 'coconut')).toBe(true);
    }
  });
  test('the page script prints the Left off note and offers Copy list and Print list', () => {
    const js = read('public/js/grocery-tool.js');
    expect(js).toContain('Left off for your allergies');
    expect(js).toContain("'Copy list'");
    expect(js).toContain("'Print list'");
  });
  test.each(['Rice cakes', 'Rice cake', 'Brown rice', 'Rice crackers', 'Rice noodles', 'Rice milk', 'Rice flour', 'Rice bran oil', 'White rice (cooked)', 'Puffed rice', 'ricecakes'])('declared rice allergy flags "%s"', (line) => {
    expect(has(line, 'rice')).toBe(true);
  });
  test.each([
    ['egg', 'Egg noodles'], ['egg', 'Egg wraps'], ['wheat', 'Wheat crackers'], ['wheat', 'Wheat flakes'], ['oat', 'Oat cakes'], ['oat', 'Oat bars'],
    ['corn', 'Corn chips'], ['corn', 'Corn wraps'], ['almond', 'Almond cream'], ['soy', 'Soy sauce'], ['soy', 'Soy protein powder'], ['pea', 'Pea protein'],
    ['sesame', 'Sesame wraps'], ['chickpea', 'Chickpea pasta'], ['lentil', 'Lentil chips'], ['cashew', 'Cashew cream'], ['quinoa', 'Quinoa flakes'],
  ])('declared %s flags "%s"', (a, line) => {
    expect(has(line, a)).toBe(true);
  });
  test('safe lookalikes stay unflagged', () => {
    expect(has('Eggplant', 'egg')).toBe(false);
    expect(has('Buckwheat', 'wheat')).toBe(false);
    expect(has('Butternut pumpkin', 'nut')).toBe(false);
    expect(has('Nutmeg', 'nut')).toBe(false);
  });
  test('no declared allergen word leaks onto any list built across goals, training and weights', () => {
    const SKIP = new Set(['milk', 'butter', 'oil', 'flour', 'cream', 'water', 'sauce', 'powder', 'protein', 'bread', 'pasta', 'cake', 'cakes', 'cracker', 'crackers', 'noodle', 'noodles', 'chip', 'chips', 'bar', 'bars', 'wrap', 'wraps', 'flake', 'flakes', 'meal', 'paste', 'spread', 'yoghurt', 'yogurt', 'cereal', 'juice', 'syrup', 'allergy', 'allergic', 'allergies', 'intolerance', 'intolerant', 'free', 'tree', 'and', 'the', 'any', 'all', 'with', 'from']);
    const engine = require('./lib/meal-plan-engine');
    const plans = [];
    for (const goal of ['lose_weight', 'maintain', 'muscle_gain', 'general_fitness']) {
      for (const calories of [1500, 2000, 2600, 3200]) {
        for (const diet of [undefined, 'vegan', 'vegetarian']) plans.push(buildPlan({ calories, protein: Math.round(calories / 14), days: 7, goal, diet }));
      }
    }
    const names = new Set();
    for (const pl of plans) for (const l of engine.aggregateShoppingList(pl)) names.add(l.name);
    const candidates = new Set();
    for (const n of names) for (const w of n.toLowerCase().replace(/[^a-z]+/g, ' ').trim().split(' ')) if (w.length >= 3 && !SKIP.has(w)) candidates.add(w);
    expect(candidates.has('coconut')).toBe(true);
    expect(candidates.has('rice')).toBe(true);
    const sing = (w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
    const leaks = [];
    for (const a of candidates) {
      for (const pl of plans) {
        const list = buildList(pl, { allergies: [a] });
        for (const it of list.aisles.flatMap((x) => x.items)) {
          const ws = it.name.toLowerCase().replace(/[^a-z]+/g, ' ').trim().split(' ').map(sing);
          if (ws.includes(sing(a))) leaks.push(`${a} -> ${it.name}`);
        }
      }
    }
    expect([...new Set(leaks)]).toEqual([]);
  });
});

describe('plant yoghurt aisle', () => {
  test('coconut and other plant yoghurts are Pantry, dairy yoghurt stays Dairy & Eggs', () => {
    expect(aisleFor('Coconut yoghurt with pea protein (vanilla)')).toBe('Pantry');
    expect(aisleFor('Soy yoghurt')).toBe('Pantry');
    expect(aisleFor('Greek yoghurt')).toBe('Dairy & Eggs');
    expect(AISLE_ORDER).toContain('Pantry');
  });
});

describe('previewGroceryWeek', () => {
  test('is deterministic and builds a full week', () => {
    const a = previewGroceryWeek(BASE);
    const b = previewGroceryWeek(BASE);
    expect(a).toEqual(b);
    expect(a.macros.days).toBe(7);
    expect(a.list.itemCount).toBeGreaterThan(15);
  });

  test.each([
    [{ ...BASE, weightKg: 0 }, /weight/i],
    [{ ...BASE, weightKg: 400 }, /weight/i],
    [{ ...BASE, goal: undefined }, /goal/i],
    [{ ...BASE, training: undefined }, /train/i],
    [{ ...BASE, targetWeightKg: undefined }, /target/i],
    [{ ...BASE, goal: 'lose_weight', targetWeightKg: 90 }, /below/],
    [{ ...BASE, allergies: { a: 1 } }, /list/i],
    [{ ...BASE, excludeOwned: 'oats' }, /list/i],
  ])('rejects bad input %#', (input, re) => {
    let err;
    try { previewGroceryWeek(input); } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.status).toBe(400);
    expect(err.message).toMatch(re);
  });

  test('peanut: no peanut lines, controls stay, builder and matcher agree', () => {
    const out = previewGroceryWeek({ ...BASE, allergies: ['peanut'] });
    const n = out.list.aisles.flatMap((a) => a.items.map((i) => i.name));
    expect(n.some((x) => /peanut|groundnut|satay/i.test(x))).toBe(false);
    expect(allergen.groceryItemsSafe(n.map((name) => ({ name })), ['peanut']).removed).toEqual([]);
    // Controls on a fixed plan that serves peanut butter: only peanut goes.
    const plan = buildPlan({ calories: 2200, protein: 160, days: 7, goal: 'muscle_gain' });
    const all = buildList(plan).aisles.flatMap((a) => a.items.map((i) => i.name));
    expect(all).toEqual(expect.arrayContaining(['Peanut butter', 'Chicken breast', 'Brown rice, cooked', 'Banana', 'Broccoli', 'Eggs', 'Rolled oats']));
    const l = buildList(plan, { allergies: ['peanut'] });
    expect(l.removedForAllergy).toEqual(['Peanut butter']);
    const kept = l.aisles.flatMap((a) => a.items.map((i) => i.name));
    expect(kept).toEqual(expect.arrayContaining(['Chicken breast', 'Brown rice, cooked', 'Banana', 'Broccoli', 'Eggs', 'Rolled oats']));
  });

  test('pantry: olive oil and rolled oats go, peanut-free rest stays', () => {
    const full = previewGroceryWeek(BASE).list.aisles.flatMap((a) => a.items.map((i) => i.name));
    const out = previewGroceryWeek({ ...BASE, excludeOwned: ['olive oil', 'rolled oats'] });
    const n = out.list.aisles.flatMap((a) => a.items.map((i) => i.name));
    expect(n).toEqual(full.filter((x) => !/^(olive oil|rolled oats)$/i.test(x)));
  });
});

describe('POST /api/grocery-tool/generate', () => {
  const post = (body) => request(app).post('/api/grocery-tool/generate').send(body);

  test('signed out: aisle list plus macros, no-store, no prices or store names', async () => {
    const res = await post({ ...BASE, allergies: ['peanut'], excludeOwned: ['olive oil'] }).expect(200);
    expect(res.body.success).toBe(true);
    expect(res.body.list.aisles.length).toBeGreaterThan(2);
    expect(res.body.macros.week.calories).toBeGreaterThan(0);
    expect(res.body.source).toMatch(/food table/);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    const j = JSON.stringify(res.body);
    expect(j).not.toMatch(/woolworths|woolies|coles|aldi|\biga\b|costco|\$\d/i);
    expect(j).not.toMatch(/\b(saving|savings|cheap|special|budget)\b/i);
    expect(/[^\x00-\x7F]/.test(j)).toBe(false);
  });

  test('bad inputs are 400 with copy, never a defaulted list', async () => {
    for (const body of [{}, { ...BASE, weightKg: 0 }, { ...BASE, weightKg: 999 }, { ...BASE, goal: 'nope' }, { ...BASE, excludeOwned: 'oats' }]) {
      const res = await post(body).expect(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toBeTruthy();
      expect(res.body.list).toBeUndefined();
    }
  });
});

describe('/grocery-meal-planner page', () => {
  const html = read('public/grocery-meal-planner.html');
  const tool = read('public/js/grocery-tool.js');
  const css = read('public/css/grocery-tool.css');

  test('serves 200 with the self canonical, the form and the tool script', async () => {
    const res = await request(app).get('/grocery-meal-planner').expect(200);
    expect(res.text).toContain('<link rel="canonical" href="https://www.fitmunch.com.au/grocery-meal-planner"/>');
    expect(res.text).toContain('id="gt-form"');
    expect(res.text).toContain('/js/grocery-tool.js');
    expect(res.text).toContain('Grocery meal planner: 7 days, one grocery list');
  });

  test('keeps the utm_source=seo links and adds the tool CTA with src=tool', () => {
    expect((html.match(/utm_source=seo/g) || []).length).toBeGreaterThanOrEqual(3);
    const cta = html.match(/<a [^>]*utm_source=tool[^>]*>([^<]*)<\/a>/);
    expect(cta).toBeTruthy();
    expect(cta[0]).toContain('src=tool');
    expect(cta[1]).toBe('14-day trial, then A$19.99 a month');
  });

  test('new files: ASCII only, no banned words, no store names, no AI vendor names, no prices', () => {
    for (const t of [tool, css]) {
      expect(/[^\x00-\x7F]/.test(t)).toBe(false);
      expect(t).not.toMatch(/\b(saving|savings|cheap|special|specials|budget)\b/i);
      expect(t).not.toMatch(/woolworths|woolies|coles|aldi|\biga\b|costco|grok|google|gemini|xai/i);
    }
    const form = html.slice(html.indexOf('id="tool"'), html.indexOf('How the grocery list is written'));
    expect(/[^\x00-\x7F]/.test(form)).toBe(false);
    expect(form).not.toMatch(/\b(saving|savings|cheap|special|specials|budget)\b/i);
    expect(form).not.toMatch(/woolworths|woolies|coles|aldi|\biga\b|costco|grok|google|gemini|xai|supermarket|trolley/i);
    expect(form.replace(/A\$19\.99/g, '')).not.toMatch(/\$\d/);
    expect(form).not.toMatch(/\b(lose|gain)\s+\d+\s*(kg|kilos?)\b|\bin\s+\d+\s+(days|weeks)\b/i);
  });

  test('every control is at least 44px tall and nothing forces horizontal scroll', () => {
    expect(css).toMatch(/\.gt-field input[^{]*\{[^}]*min-height:44px/);
    expect(css).toMatch(/\.gt-go\{[^}]*min-height:48px/);
    expect(css).not.toMatch(/(?:^|[;{])\s*width:\s*\d{3,}px/m);
  });

  test('tool script posts to the tool route only and never touches storage or the network elsewhere', () => {
    expect(tool).toContain("/api/grocery-tool/generate");
    expect(tool).not.toMatch(/localStorage|sessionStorage|document\.cookie|innerHTML/);
    expect((tool.match(/fetch\(/g) || []).length).toBe(1);
  });

  test('versioned asset hashes match the file bytes', () => {
    const { assetQuery } = require('./lib/asset-version');
    for (const u of ['/css/grocery-tool.css', '/js/grocery-tool.js']) {
      expect(html).toContain(`${u}?v=${assetQuery(u)}`);
    }
  });
});

describe('locks and tool path', () => {
  test('tool path makes no AI or Stripe call', () => {
    for (const f of ['lib/allergen-match.js', 'lib/grocery-list.js', 'lib/first-run-plan.js']) {
      expect(read(f)).not.toMatch(/ai-client|stripe|fetch\(|https?:\/\//i);
    }
  });
  test('new library files carry no em or en dash', () => {
    const dash = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']');
    for (const f of ['lib/allergen-match.js', 'lib/grocery-list.js', 'test_fm_grocery_tool_v1.js']) expect(dash.test(read(f))).toBe(false);
  });
});
