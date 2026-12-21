'use strict';
// Train 4: repeat a day across the week, alternate two dinners, save the customised plan to the schedule,
// plus two site copy fixes. The client functions are cut out of app.html and run in a vm with a small fake DOM.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const engine = require('./lib/meal-plan-engine');
const hw = require('./public/js/fm-home-week');

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), 'utf8');
const html = read('public', 'app.html');

const START = '// ── Customise the generated week';
const END = 'async function savePlanAndBuildList() {';
const block = html.slice(html.indexOf(START), html.indexOf(END));

function fakeEl(extra) {
  const el = { hidden: false, value: '', disabled: false, style: {}, children: [], attrs: {},
    appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attrs[k] = v; }, ...extra };
  Object.defineProperty(el, 'textContent', {
    get() { return this._t || ''; },
    set(v) { this._t = v; if (v === '') this.children = []; },
    configurable: true,
  });
  return el;
}

function harness(plan, apiImpl) {
  const els = {};
  ['mp-save-status', 'mp-undo-btn', 'mp-alt-panel', 'mp-alt-open-btn', 'mp-save-sched-btn'].forEach((id) => { els[id] = fakeEl({}); });
  ['mp-alt-a', 'mp-alt-b'].forEach((id) => { els[id] = fakeEl({ id }); els[id + '-list'] = fakeEl({ id: id + '-list' }); });
  const toasts = []; const calls = [];
  const ctx = {
    S_activePlan: plan, JSON, Math, Object, Array, Number, String, RegExp,
    document: {
      getElementById: (id) => els[id] || null,
      createElement: () => fakeEl({}),
      querySelectorAll: () => Array.from({ length: 14 }, (_, i) => ({ i })),
    },
    toast: (m, t) => toasts.push([m, t || 'success']),
    loadMealPlans: () => { calls.push(['loadMealPlans']); },
    renderMealPlan: () => { ctx.S_mpDayIdx = 0; ctx.rendered = (ctx.rendered || 0) + 1; ctx.mpFillAltSelects(); },
    showPlanDay: (i) => { ctx.S_mpDayIdx = i; },
    API: async (p, o) => {
      calls.push([p, o && o.method, o && o.body ? JSON.parse(o.body) : null]);
      return apiImpl ? apiImpl(p, o, calls) : { success: true, plan: { id: 7 } };
    },
  };
  vm.createContext(ctx);
  // let at top level is not a property of the context, so run as var and keep it readable from the tests.
  vm.runInContext(block.replace(/^let S_/gm, 'var S_'), ctx);
  return { ctx, els, toasts, calls };
}

const freshPlan = () => engine.buildPlan({ calories: 1860, protein: 141, days: 7, dietary: [] });
const stripName = (d) => { const c = JSON.parse(JSON.stringify(d)); delete c.day; return c; };
const getPlan = (h) => h.ctx.S_activePlan;

describe('the extracted block exists and is additive', () => {
  it('is found in app.html with all controls wired', () => {
    expect(block.length).toBeGreaterThan(1000);
    for (const f of ['mpRepeatDayAllWeek', 'mpAlternateDinners', 'mpSaveToSchedule', 'mpPersistActivePlan', 'mpUndoEdit']) expect(block).toContain('function ' + f);
    for (const h of ['mpRepeatDayAllWeek()', 'mpToggleAltPanel()', 'mpAlternateDinners()', 'mpSaveToSchedule()', 'mpUndoEdit()']) expect(html).toContain('onclick="' + h + '"');
  });
  it('keeps the existing buttons and functions', () => {
    for (const s of ['onclick="generateMealPlan()">↻ Regenerate', 'onclick="savePlanAndBuildList()"', 'id="mp-day-tabs"', 'id="mp-day-content"', 'function renderPlanDay(', 'function showPlanDay(', 'function renderMealPlan(', 'function buildAiShoppingList(']) expect(html).toContain(s);
  });
  it('controls are at least 44px tall and sit inside the plan output, with no fixed widths', () => {
    const seg = html.slice(html.indexOf('id="mp-customise"'), html.indexOf('id="mp-day-content"'));
    const controls = seg.match(/<(button|select)[^>]*>/g);
    expect(controls.length).toBe(5);
    controls.forEach((b) => expect(b).toMatch(/min-height:44px/));
    expect(seg).not.toMatch(/<select/);
    expect(seg).not.toMatch(/width:\s*\d{3,}px/);
    expect(html.indexOf('id="mp-customise"')).toBeGreaterThan(html.indexOf('id="mp-plan-output"'));
    expect(seg).toMatch(/id="mp-save-status" role="status"/);
  });
});

describe('repeat this day all week', () => {
  it('copies the viewed day to all 7 days, keeping day names, and updates the averages', () => {
    const h = harness(freshPlan());
    h.ctx.S_mpDayIdx = 2;
    const src = JSON.parse(JSON.stringify(getPlan(h).days[2]));
    h.ctx.mpRepeatDayAllWeek();
    const p = getPlan(h);
    expect(p.days).toHaveLength(7);
    expect(p.days.map((d) => d.day)).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
    p.days.forEach((d) => expect(stripName(d)).toEqual(stripName(src)));
    expect(p.avgDailyCalories).toBe(src.dailyTotals.calories);
    expect(p.avgDailyProtein).toBe(src.dailyTotals.protein);
    expect(h.ctx.rendered).toBe(1);
    expect(h.els['mp-undo-btn'].hidden).toBe(false);
    expect(h.els['mp-save-status'].textContent).toMatch(/Not saved yet/);
  });
  it('days are independent copies, not shared references', () => {
    const h = harness(freshPlan());
    h.ctx.mpRepeatDayAllWeek();
    const p = getPlan(h);
    p.days[0].meals.dinner.name = 'Changed';
    expect(p.days[1].meals.dinner.name).not.toBe('Changed');
  });
  it('keeps a plan shorter than 7 days at its own length', () => {
    const plan = engine.buildPlan({ calories: 1860, protein: 141, days: 3, dietary: [] });
    expect(plan.days).toHaveLength(3);
    const h = harness(plan);
    h.ctx.mpRepeatDayAllWeek();
    expect(getPlan(h).days).toHaveLength(3);
    expect(h.els['mp-save-status'].textContent).toMatch(/repeated across all 3 days\./);
  });
  it('keeps allergen warnings and unchecked flags on every copy', () => {
    const plan = freshPlan();
    plan.days[1].meals.lunch.allergenWarning = { allergens: ['peanuts'], message: 'Contains peanuts' };
    plan.days[1].meals.dinner.unchecked = true;
    const h = harness(plan);
    h.ctx.S_mpDayIdx = 1;
    h.ctx.mpRepeatDayAllWeek();
    getPlan(h).days.forEach((d) => {
      expect(d.meals.lunch.allergenWarning.message).toBe('Contains peanuts');
      expect(d.meals.dinner.unchecked).toBe(true);
    });
  });
  it('undo restores the previous week and averages', () => {
    const plan = freshPlan();
    const before = JSON.parse(JSON.stringify(plan));
    const h = harness(plan);
    h.ctx.S_mpDayIdx = 4;
    h.ctx.mpRepeatDayAllWeek();
    h.ctx.mpUndoEdit();
    expect(getPlan(h).days).toEqual(before.days);
    expect(getPlan(h).avgDailyCalories).toBe(before.avgDailyCalories);
    expect(h.els['mp-undo-btn'].hidden).toBe(true);
  });
});

describe('alternate two dinners', () => {
  const twoDifferent = (plan) => {
    const names = plan.days.map((d) => d.meals.dinner && d.meals.dinner.name);
    const b = names.findIndex((n, i) => i > 0 && n !== names[0]);
    expect(b).toBeGreaterThan(0);
    return [0, b];
  };
  it('lists every dinner in the plan, labelled with its day', () => {
    const h = harness(freshPlan());
    h.ctx.mpFillAltSelects();
    ['mp-alt-a', 'mp-alt-b'].forEach((id) => {
      const opts = h.els[id + '-list'].children;
      expect(opts).toHaveLength(7);
      expect(opts[0].textContent).toMatch(/^Mon: /);
      expect(opts[6].textContent).toMatch(/^Sun: /);
    });
  });
  it('the picker marks exactly one option as checked and keeps .value in step', () => {
    const h = harness(freshPlan());
    h.ctx.mpFillAltSelects();
    const opts = h.els['mp-alt-b-list'].children;
    opts[3].onclick();
    expect(h.els['mp-alt-b'].value).toBe('3');
    expect(opts.filter((o) => o.attrs['aria-checked'] === 'true')).toHaveLength(1);
    expect(opts[3].attrs['aria-checked']).toBe('true');
    expect(opts[3].attrs.tabindex).toBe('0');
    opts[3].onkeydown({ key: 'ArrowDown', preventDefault() {} });
    expect(h.els['mp-alt-b'].value).toBe('4');
    opts[4].onkeydown({ key: 'ArrowUp', preventDefault() {} });
    expect(h.els['mp-alt-b'].value).toBe('3');
  });
  it('the picker markup is an accessible radiogroup labelled by the Dinner A / B text, 44px and 16px options, no overflow', () => {
    const seg = html.slice(html.indexOf('id="mp-alt-panel"'), html.indexOf('id="mp-alt-apply-btn"'));
    expect(seg).toMatch(/id="mp-alt-a-label">Dinner A \(odd days\)</);
    expect(seg).toMatch(/id="mp-alt-b-label"[^>]*>Dinner B \(even days\)</);
    expect(seg).not.toMatch(/Dinner [AB] \(days/);
    expect(seg).not.toMatch(/id="mp-alt-[ab]-label"[^>]*>[^<]*\b7\b/);
    expect(seg).toMatch(/id="mp-alt-a-list" role="radiogroup" aria-labelledby="mp-alt-a-label"/);
    expect(seg).toMatch(/id="mp-alt-b-list" role="radiogroup" aria-labelledby="mp-alt-b-label"/);
    expect(seg).toMatch(/<input type="hidden" id="mp-alt-a"/);
    expect(seg).toMatch(/<input type="hidden" id="mp-alt-b"/);
    const rule = html.match(/#mp-customise \.mp-alt-opt\{[^}]*\}/)[0];
    expect(rule).toMatch(/min-height:44px/);
    expect(rule).toMatch(/font-size:16px/);
    expect(rule).toMatch(/white-space:normal/);
    expect(rule).toMatch(/max-width:100%/);
    expect(html).toMatch(/\.mp-alt-opt\[aria-checked="true"\]\{/);
    expect(block).toMatch(/setAttribute\('role', 'radio'\)/);
  });
  it('puts dinner A on days 1,3,5,7 and B on days 2,4,6, keeping each own items and macros', () => {
    const plan = freshPlan();
    const [ia, ib] = twoDifferent(plan);
    const A = JSON.parse(JSON.stringify(plan.days[ia].meals.dinner));
    const B = JSON.parse(JSON.stringify(plan.days[ib].meals.dinner));
    const lunches = plan.days.map((d) => d.meals.lunch.name);
    const h = harness(plan);
    h.els['mp-alt-a'].value = String(ia); h.els['mp-alt-b'].value = String(ib);
    h.ctx.mpAlternateDinners();
    const p = getPlan(h);
    expect(p.days).toHaveLength(7);
    p.days.forEach((d, i) => {
      expect(d.meals.dinner).toEqual(i % 2 === 0 ? A : B);
      expect(d.meals.lunch.name).toBe(lunches[i]);
      const sum = ['breakfast', 'lunch', 'dinner', 'snack'].reduce((s, k) => s + (Number(d.meals[k] && d.meals[k].calories) || 0), 0);
      expect(d.dailyTotals.calories).toBe(Math.round(sum));
    });
    expect(p.avgDailyCalories).toBe(Math.round(p.days.reduce((s, d) => s + d.dailyTotals.calories, 0) / 7));
    expect(h.els['mp-save-status'].style.color).toBe('');
    expect(h.toasts).toHaveLength(0);
  });
  it('refuses the same dinner twice or a missing dinner, and changes nothing', () => {
    const plan = freshPlan();
    const before = JSON.stringify(plan.days);
    const h = harness(plan);
    h.els['mp-alt-a'].value = '0'; h.els['mp-alt-b'].value = '0';
    h.ctx.mpAlternateDinners();
    expect(h.els['mp-save-status'].textContent).toBe('Pick two different dinners to alternate.');
    expect(h.els['mp-save-status'].style.color).toBe('#92400e');
    h.els['mp-alt-a'].value = '0'; h.els['mp-alt-b'].value = '99';
    h.ctx.mpAlternateDinners();
    expect(h.els['mp-save-status'].textContent).toBe('Pick two dinners from the plan.');
    expect(h.els['mp-save-status'].style.color).toBe('#92400e');
    expect(JSON.stringify(getPlan(h).days)).toBe(before);
    expect(h.toasts).toHaveLength(0);
  });
  it('keeps allergen warnings on the alternated dinners', () => {
    const plan = freshPlan();
    const [ia, ib] = twoDifferent(plan);
    plan.days[ia].meals.dinner.allergenWarning = { allergens: ['dairy'], message: 'Contains dairy' };
    plan.days[ib].meals.dinner.unchecked = true;
    const h = harness(plan);
    h.els['mp-alt-a'].value = String(ia); h.els['mp-alt-b'].value = String(ib);
    h.ctx.mpAlternateDinners();
    getPlan(h).days.forEach((d, i) => {
      if (i % 2 === 0) expect(d.meals.dinner.allergenWarning.message).toBe('Contains dairy');
      else expect(d.meals.dinner.unchecked).toBe(true);
    });
  });
  it('works on a plan shorter than 7 days and keeps its length', () => {
    const plan = engine.buildPlan({ calories: 1860, protein: 141, days: 4, dietary: [] });
    const [ia, ib] = twoDifferent(plan);
    const h = harness(plan);
    h.els['mp-alt-a'].value = String(ia); h.els['mp-alt-b'].value = String(ib);
    h.ctx.mpAlternateDinners();
    expect(getPlan(h).days).toHaveLength(4);
  });
  it('keeps the current picks across a redraw, and falls back to defaults when they no longer exist', () => {
    const h = harness(freshPlan());
    h.ctx.mpFillAltSelects();
    h.els['mp-alt-a-list'].children[2].onclick();
    h.els['mp-alt-b-list'].children[5].onclick();
    h.ctx.mpFillAltSelects();
    expect(h.els['mp-alt-a'].value).toBe('2');
    expect(h.els['mp-alt-b'].value).toBe('5');
    expect(h.els['mp-alt-b-list'].children[5].attrs['aria-checked']).toBe('true');
    h.ctx.S_activePlan = engine.buildPlan({ calories: 1860, protein: 141, days: 4, dietary: [] });
    h.ctx.mpFillAltSelects();
    expect(h.els['mp-alt-a'].value).toBe('2');
    expect(h.els['mp-alt-b'].value).not.toBe('5');
    expect(h.els['mp-alt-b-list'].children).toHaveLength(4);
    delete h.ctx.S_activePlan.days[2].meals.dinner;
    h.ctx.mpFillAltSelects();
    expect(h.els['mp-alt-a'].value).not.toBe('2');
  });
  it('dinner labels are the day prefix plus the full dinner name, never cut with "..."', () => {
    const plan = freshPlan();
    const h = harness(plan);
    h.ctx.mpFillAltSelects();
    ['mp-alt-a', 'mp-alt-b'].forEach((id) => {
      h.els[id + '-list'].children.forEach((o, i) => {
        const full = plan.days[i].meals.dinner.name;
        expect(o.textContent).toBe(plan.days[i].day.substring(0, 3) + ': ' + full);
        expect(o.textContent).not.toMatch(/\.\.\./);
        expect(o.textContent).not.toMatch(/cal/);
      });
    });
  });
  it('every dinner name the engine can produce appears whole in its label', () => {
    const names = new Set();
    for (let c = 1400; c <= 3200; c += 200) {
      engine.buildPlan({ calories: c, protein: 140, days: 7, dietary: [] }).days.forEach((d) => names.add(d.meals.dinner.name));
    }
    const long = Array.from(names).sort((x, y) => y.length - x.length)[0];
    const plan = freshPlan();
    plan.days[0].meals.dinner.name = long;
    const h = harness(plan);
    h.ctx.mpFillAltSelects();
    expect(h.els['mp-alt-a-list'].children[0].textContent).toBe('Mon: ' + long);
  });
});

describe('save to schedule', () => {
  const apiCalls = (h) => h.calls.filter((c) => c[0].startsWith('/meal-plans'));
  it('first save POSTs the customised week to /meal-plans, in the shape the API and Home read', async () => {
    const h = harness(freshPlan());
    h.ctx.mpRepeatDayAllWeek();
    await h.ctx.mpSaveToSchedule();
    const [p, method, body] = apiCalls(h)[0];
    expect([p, method]).toEqual(['/meal-plans', 'POST']);
    expect(body.meals).toHaveLength(7);
    expect(body.name).toBe(getPlan(h).planName);
    expect(body.totalCalories).toBe(getPlan(h).avgDailyCalories);
    expect(h.ctx.S_mpSavedId).toBe(7);
    expect(h.els['mp-save-status'].textContent).toMatch(/^Saved to your schedule/);
    expect(h.els['mp-save-status'].textContent).toMatch(/saved/i);
    expect(h.els['mp-save-status'].style.color).toBe('');
    expect(h.toasts).toHaveLength(0);
    expect(h.calls.some((c) => c[0] === 'loadMealPlans')).toBe(true);
    const s = hw.summary({ id: 7, name: body.name, meals: body.meals });
    expect(s.days).toHaveLength(7);
  });
  it('repeated saves PUT the same row, never a second POST', async () => {
    const h = harness(freshPlan());
    await h.ctx.mpSaveToSchedule();
    h.ctx.mpRepeatDayAllWeek();
    await h.ctx.mpSaveToSchedule();
    await h.ctx.mpSaveToSchedule();
    const api = apiCalls(h);
    expect(api.map((c) => c[1] + ' ' + c[0])).toEqual(['POST /meal-plans', 'PUT /meal-plans/7', 'PUT /meal-plans/7']);
    expect(api[1][2].userEdited).toBe(true);
    expect(api[1][2].meals).toHaveLength(7);
  });
  it('if the saved row was deleted elsewhere, it is saved again as a new plan', async () => {
    let n = 0;
    const h = harness(freshPlan(), (p, o) => (o.method === 'PUT' ? { error: 'Plan not found' } : { success: true, plan: { id: 10 + (n++) } }));
    await h.ctx.mpSaveToSchedule();
    await h.ctx.mpSaveToSchedule();
    expect(h.ctx.S_mpSavedId).toBe(11);
    expect(h.els['mp-save-status'].textContent).toMatch(/^Saved/);
  });
  it('a failed save says so and is not reported as saved', async () => {
    const h = harness(freshPlan(), () => ({ success: false, error: 'boom' }));
    await h.ctx.mpSaveToSchedule();
    expect(h.els['mp-save-status'].textContent).toMatch(/Could not save/);
    expect(h.els['mp-save-status'].style.color).toBe('#991b1b');
    expect(h.toasts).toHaveLength(0);
    expect(h.ctx.S_mpSavedId).toBeNull();
    expect(h.els['mp-save-sched-btn'].disabled).toBe(false);
  });
  it('a thrown network error is caught and the button comes back', async () => {
    const h = harness(freshPlan(), () => { throw new Error('offline'); });
    await h.ctx.mpSaveToSchedule();
    expect(h.els['mp-save-status'].textContent).toMatch(/offline/);
    expect(h.els['mp-save-sched-btn'].disabled).toBe(false);
  });
  it('server allergen warnings from the save are surfaced', async () => {
    const h = harness(freshPlan(), () => ({ success: true, plan: { id: 3 }, allergenWarnings: [{ meal: 'X', contains: ['peanuts'] }] }));
    await h.ctx.mpSaveToSchedule();
    expect(h.els['mp-save-status'].textContent).toMatch(/flagged meals/);
  });
  it('Build shopping list shares the save path, and a newly generated plan resets the saved id', async () => {
    expect(html).toMatch(/async function savePlanAndBuildList\(\) \{[\s\S]*?await mpPersistActivePlan\(\)/);
    expect(html).toMatch(/S_activePlan\.notice = r\.notice \|\| '';\s*mpResetEdits\(\);/);
    const h = harness(freshPlan());
    await h.ctx.mpSaveToSchedule();
    h.ctx.mpResetEdits();
    expect(h.ctx.S_mpSavedId).toBeNull();
  });
  it('the server routes the client relies on re-check allergens and mark the edit', () => {
    const api = read('api_server.js');
    expect(api).toContain("router.post('/meal-plans'");
    expect(api).toContain("router.put('/meal-plans/:id'");
    expect(api).toMatch(/enforceSavedMeals\(sentMeals/);
    expect(api).toMatch(/userEdited = req\.body && req\.body\.userEdited === true/);
  });
});

describe('Coach chat flow is left alone', () => {
  it('sendChat still posts free text only, with no plan save', () => {
    const i = html.indexOf('async function sendChat(');
    const body = html.slice(i, html.indexOf('// ── WEEKLY REVIEW', i));
    expect(body).not.toMatch(/meal-plans/);
  });
});

describe('site copy fixes', () => {
  const index = read('public', 'index.html');
  const pricing = read('public', 'pricing.html');
  it('index card no longer says receipt-first and matches the receipt-after-the-shop positioning', () => {
    expect(index).not.toContain('Receipt-first week plans from the supermarket');
    expect(index).toContain('<p>Week plans for the shop you already do, in grams. Scan the receipt after the shop.</p>');
    expect(index).toContain('A receipt comes after the shop');
  });
  it('Free AI line keeps the hidden placeholder and adds a noscript line with the number 10', () => {
    for (const page of [index, pricing]) {
      expect(page).toContain('<li data-free-ai hidden>Free includes AI actions a month</li>');
      expect(page).toContain('<noscript><li>Free includes 10 AI actions a month</li></noscript>');
    }
  });
  it('the number in the fallback matches the server default', () => {
    expect(require('./lib/ai-usage').freeMonthlyLimit()).toBe(10);
  });
  it('the JS fill from config is still the source of truth for JS users', () => {
    expect(pricing).toContain('freeAiMonthly');
    expect(index).toContain('freeAiMonthly');
  });
});

describe('day count is kept', () => {
  const pick = (plan) => { const n = plan.days.map((d) => d.meals.dinner.name); return [0, n.findIndex((x, i) => i > 0 && x !== n[0])]; };
  [5, 7].forEach((len) => {
    it(len + '-day plan stays ' + len + ' after Repeat and after Alternate', () => {
      const mk = () => engine.buildPlan({ calories: 1860, protein: 141, days: len, dietary: [] });
      const h = harness(mk());
      h.ctx.mpRepeatDayAllWeek();
      expect(getPlan(h).days).toHaveLength(len);
      const plan = mk();
      const [ia, ib] = pick(plan);
      const h2 = harness(plan);
      h2.els['mp-alt-a'].value = String(ia); h2.els['mp-alt-b'].value = String(ib);
      h2.ctx.mpAlternateDinners();
      expect(getPlan(h2).days).toHaveLength(len);
    });
  });
});

describe('undo button visibility (M1)', () => {
  it('CSS makes #mp-undo-btn[hidden] display:none !important', () => {
    expect(html).toMatch(/#mp-undo-btn\[hidden\][^{]*\{[^}]*display:\s*none\s*!important/);
  });
  it('markup has hidden on the undo button', () => {
    expect(html).toMatch(/<button[^>]*id="mp-undo-btn"[^>]*\shidden[\s>]/);
  });
  it('hidden on fresh plan, shown after an edit, hidden after undo', () => {
    const h = harness(freshPlan());
    h.ctx.mpResetEdits();
    expect(h.els['mp-undo-btn'].hidden).toBe(true);
    h.ctx.mpRepeatDayAllWeek();
    expect(h.els['mp-undo-btn'].hidden).toBe(false);
    h.ctx.mpUndoEdit();
    expect(h.els['mp-undo-btn'].hidden).toBe(true);
  });
});

describe('readable controls and toasts (S3, S4)', () => {
  it('customise controls and status line are at least 14px, picker options 16px', () => {
    expect(html).toMatch(/#mp-customise \.btn,#mp-customise \.form-label,#mp-customise \.meal-type-label\{font-size:14px\}/);
    const card = html.slice(html.indexOf('id="mp-customise"'), html.indexOf('id="mp-day-content"'));
    expect(card).not.toMatch(/font-size:\s*\.\d+rem|font-size:\s*1[0-3]px/);
    expect(card).toMatch(/id="mp-save-status"[^>]*font-size:14px/);
  });
  it('toast() keeps its original positioning for the whole app', () => {
    const t = html.slice(html.indexOf('function toast('), html.indexOf('function shareNative'));
    expect(t).not.toMatch(/innerWidth|top:/);
    expect(t).toContain('position:fixed;bottom:${24 + stack * 76}px;right:24px;z-index:9999');
  });
  it('the Customise actions report in #mp-save-status and never raise a toast', () => {
    const fns = ['mpRepeatDayAllWeek', 'mpAlternateDinners', 'mpSaveToSchedule', 'mpUndoEdit', 'mpCommit', 'mpFillAltSelects'];
    fns.forEach((f) => {
      const i = block.indexOf('function ' + f + '(');
      const body = block.slice(i, block.indexOf('\n}\n', i));
      expect(body).not.toMatch(/\btoast\(/);
    });
    const h = harness(freshPlan());
    h.ctx.mpRepeatDayAllWeek();
    expect(h.els['mp-save-status'].textContent).toMatch(/repeated across all 7 days/);
    h.ctx.mpUndoEdit();
    expect(h.els['mp-save-status'].textContent).toMatch(/undone/);
    expect(h.toasts).toHaveLength(0);
  });
});

describe('hygiene of added lines', () => {
  const added = [block, html.slice(html.indexOf('id="mp-customise"'), html.indexOf('id="mp-day-content"'))].join('\n');
  it('no em/en dashes, Pty Ltd, GST, vendor names or supermarket prices', () => {
    const dashes = new RegExp('[\\u2013\\u2014]');
    expect(added.replace(/\/\/ ── [^\n]*/, '')).not.toMatch(dashes);
    expect(added).not.toMatch(/Pty Ltd|\bGST\b|Grok|Google|Gemini|Woolworths|Coles/i);
  });
});
