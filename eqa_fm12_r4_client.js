'use strict';
/**
 * EQA FM-12 r4 client harness (LOCKED, owned by Elite QA, 1 Dec 2026; commit unchanged, do not edit).
 * TIMING-AWARE. A saved plan never paints a stale plan frame on Home or My Plan.
 * Runs the REAL public/app.html functions (loaded on first use) and app.html's /js scripts with a stateful fake API.
 * Every /portal/me read that starts after a save's write is HELD (in flight) until the harness releases it.
 * While it is held the customer taps Home, then My Plan (nav). Those frames must not show the previous plan.
 * Then the read is released and Home and My Plan must show the new plan. Two saves in a row per mode.
 * EQA_MODE = manual | generated | edit. EQA_FAIL=1 makes every save return { success: false }.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.EQA_REPO || __dirname;

// ---- browser-ish globals ------------------------------------------------------------------
function deep(name) {
  const f = function () { return deep(name + '()'); };
  return new Proxy(f, {
    get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : k === 'length' ? 0 : deep(name + '.' + String(k))),
    apply: () => deep(name + '()'),
    construct: () => deep('new ' + name),
  });
}
const els = {};
function el(id) {
  if (!els[id]) {
    els[id] = new Proxy({ id, value: '', textContent: '', innerHTML: '', disabled: false, checked: false, dataset: {}, style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      setAttribute() {}, getAttribute() { return null; }, removeAttribute() {}, addEventListener() {}, removeEventListener() {},
      appendChild(x) { return x; }, querySelector() { return null; }, querySelectorAll() { return []; }, focus() {}, blur() {}, closest() { return null; } }, {
      get: (t, k) => (k in t ? t[k] : (k === 'then' ? undefined : deep('el.' + String(k)))),
    });
  }
  return els[id];
}
const store = {};
global.window = global; global.self = global;
global.document = { getElementById: el, querySelector: () => null, querySelectorAll: () => [], createElement: (t) => el('new-' + t + Math.random()),
  addEventListener() {}, removeEventListener() {}, body: el('body'), documentElement: el('html'), readyState: 'complete', cookie: '' };
global.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
global.sessionStorage = global.localStorage;
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'eqa', language: 'en-AU', languages: ['en-AU'] }, configurable: true }); } catch (_) {}
global.location = { href: 'https://fitmunch.com.au/app.html', pathname: '/app.html', search: '', hash: '', origin: 'https://fitmunch.com.au' };
global.addEventListener = () => {}; global.removeEventListener = () => {};
global.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
global.requestAnimationFrame = (f) => setTimeout(f, 0);

// ---- load app.html's own /js scripts in order ---------------------------------------------
const html = fs.readFileSync(path.join(ROOT, 'public/app.html'), 'utf8');
const loadErrors = [];
for (const m of html.matchAll(/<script[^>]*\ssrc="\/js\/([\w.-]+\.js)(?:\?[^"]*)?"[^>]*><\/script>/g)) {
  if (/chart|\.min\.js$/.test(m[1])) continue;
  const file = path.join(ROOT, 'public/js', m[1]);
  if (!fs.existsSync(file)) continue;
  try { vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file }); } catch (e) { loadErrors.push(m[1] + ': ' + e.message); }
}

// ---- extract functions and the S.mealsDate initialiser from app.html inline script ---------
function skipString(s, i) { // s[i] is a quote; returns index after closing quote
  const q = s[i]; i++;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') { i += 2; continue; }
    if (q === '`' && c === '$' && s[i + 1] === '{') { i = matchClose(s, i + 1) + 1; continue; }
    if (c === q) return i + 1;
    i++;
  }
  return i;
}
function matchClose(s, open) { // s[open] is { ( or [ ; returns index of its match
  const pairs = { '{': '}', '(': ')', '[': ']' };
  const stack = [pairs[s[open]]];
  let i = open + 1;
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(s, i); continue; }
    if (c === '/' && s[i + 1] === '/') { const n = s.indexOf('\n', i); i = n < 0 ? s.length : n; continue; }
    if (c === '/' && s[i + 1] === '*') { const n = s.indexOf('*/', i + 2); i = n < 0 ? s.length : n + 2; continue; }
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === stack[stack.length - 1]) { stack.pop(); if (!stack.length) return i; }
    i++;
  }
  throw new Error('unbalanced from ' + open);
}
function fnSource(name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
  const m = re.exec(html);
  if (!m) throw new Error('app.html has no function ' + name);
  const paramsOpen = m.index + m[0].length - 1;
  const bodyOpen = html.indexOf('{', matchClose(html, paramsOpen));
  return html.slice(m.index, matchClose(html, bodyOpen) + 1);
}

const MODE = process.env.EQA_MODE || 'generated';
const ROUNDS = parseInt(process.env.EQA_ROUNDS || '1', 10);
const FAIL = process.env.EQA_FAIL === '1';
const USER = '00000000-0000-4000-8000-00000000c0de';
const apiCalls = [];
let reloads = 0;
let holding = false;
let wrote = false;
const held = [];
function release() { holding = false; while (held.length) held.shift()(); }
global.location.reload = () => { reloads++; };
const db = { plans: [{ id: 101, user_id: USER, name: 'EQA Old Plan', workouts: [{ day: 1, exercises: [{ name: 'Squat', sets: 3, reps: '10' }] }], created_at: '2026-11-30T00:00:00Z' }], nextId: 200 };
const MEAL = { plan_type: 'meal', meal_plan_name: 'EQA Meal Week', total_calories: 2100, meals: [] };
function portalMe() {
  const p = db.plans[db.plans.length - 1] || null;
  return { success: true, pt: null, mealPlan: MEAL, recentMeals: [], recentWorkouts: [], shoppingLists: [], favourites: [],
    workoutPlan: p ? { id: p.id, user_id: p.user_id, workout_plan_name: p.name, workouts: p.workouts, created_at: p.created_at } : null };
}
const S = { user: { id: USER, name: 'EQA', role: 'client' }, token: 'eqa', portalData: null, goals: { targetCalories: 2100 }, workoutPlans: [], mealPlans: [], clients: [] };
global.fetch = async () => ({ status: 200, ok: true, text: async () => JSON.stringify({ success: true, plans: [] }), json: async () => ({ success: true, plans: [] }) });
const toasts = [];
const errors = [];
const sb = {
  S, document: global.document, currentView: '', S_activeWorkoutPlan: null, S_mealPlansCache: null, _editWpId: null, _wpExCount: 0, _editWpExCount: 0, moreOpen: false,
  toast: (msg, kind) => { toasts.push({ msg: String(msg), kind: kind || 'ok', at: apiCalls.length }); },
  API: async (url, opts) => {
    const method = (opts && opts.method) || 'GET';
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    apiCalls.push({ url: String(url), method });
    const u = String(url);
    if (u === '/portal/me') {
      if (holding && wrote) return new Promise((res) => held.push(() => res(portalMe())));
      return portalMe();
    }
    if (u === '/workout-plans' && method === 'POST') {
      if (FAIL) return { success: false, error: 'eqa fail' };
      const plan = { id: db.nextId++, user_id: USER, name: body.name, workouts: body.workouts || [], created_at: new Date(Date.now() + db.nextId * 1000).toISOString() };
      db.plans.push(plan);
      wrote = true;
      return { success: true, plan };
    }
    if (/^\/workout-plans\/\d+$/.test(u) && method === 'PUT') {
      if (FAIL) return { success: false, error: 'eqa fail' };
      const p = db.plans.find((x) => String(x.id) === u.split('/').pop());
      if (p && body && body.workouts) p.workouts = body.workouts;
      wrote = true;
      return { success: true, plan: p };
    }
    if (u.startsWith('/workout-plans') && method === 'GET') return { success: true, plans: db.plans.slice().reverse() };
    if (u.startsWith('/meal-plans') && method === 'GET') return { success: true, plans: [] };
    if (u.startsWith('/user/profile')) return { success: false };
    return { success: true };
  },
};
const fnCache = {};
function hasAppFunction(k) { return new RegExp('(?:async\\s+)?function\\s+' + k.replace(/[$]/g, '\\$') + '\\s*\\(').test(html); }
const scope = new Proxy(sb, {
  has(t, k) {
    if (k in t) return true;
    if (typeof k !== 'string' || k === 'undefined' || k === 'NaN' || k === 'Infinity') return false;
    if (/^[A-Za-z_$][\w$]*$/.test(k) && hasAppFunction(k)) {
      try { t[k] = build(sourceOf(k), k); return true; } catch (e) { errors.push('load ' + k + ': ' + e.message); }
    }
    try { if (vm.runInThisContext('typeof ' + k) !== 'undefined') return false; } catch (_) { return false; }
    return true;
  },
  get(t, k) { if (k in t) return t[k]; if (k === Symbol.unscopables) return undefined; return deep(String(k)); },
  set(t, k, v) { t[k] = v; return true; },
});
function build(src, ret) { return new Function('__s', 'with (__s) { ' + src + '\n return ' + ret + '; }')(scope); }
function lineSource(name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
  const m = re.exec(html);
  if (!m) throw new Error('app.html has no function ' + name);
  const end = html.indexOf('\n}\n', m.index);
  if (end < 0) throw new Error('no end for ' + name);
  return html.slice(m.index, end + 2);
}
function sourceOf(n) { try { return fnSource(n); } catch (e) { return lineSource(n); } }
function fn(name) { if (!(name in sb)) scope[name] = build(sourceOf(name), name); return sb[name]; }
async function settle() { for (let i = 0; i < 30; i++) { await new Promise((r) => setImmediate(r)); await new Promise((r) => setTimeout(r, 0)); } }
const html_ = (id) => String(el(id).innerHTML || '');
const NAMES = ['EQA New Plan A', 'EQA New Plan B'];

async function main() {
  const out = { loadErrors, mode: MODE, rounds: [] };
  // Page load: Home is built once from /portal/me (plan OLD).
  await fn('loadPortalHome')().catch((e) => errors.push('initial loadPortalHome: ' + e.message));
  await settle();
  out.before = { home: html_('home-workoutplan'), portal: S.portalData && S.portalData.workoutPlan && S.portalData.workoutPlan.workout_plan_name };
  sb.currentView = 'workout-plans';
  for (let i = 0; i < ROUNDS; i++) {
    const name = NAMES[i] || ('EQA New Plan ' + i);
    const mark = apiCalls.length;
    const tmark = toasts.length;
    const r = { name };
    holding = true; wrote = false;
    let p = null;
    try {
      if (MODE === 'manual') {
        el('wp-name').value = name; el('wp-desc').value = ''; el('wp-level').value = 'beginner'; el('wp-freq').value = '3';
        p = fn('saveWorkoutPlan')();
      } else if (MODE === 'generated') {
        sb.S_activeWorkoutPlan = { planName: name, summary: 'EQA', level: 'beginner', frequency: 3, workouts: [{ day: 1, exercises: [{ name: 'Glute bridge', sets: 3, reps: '12' }] }] };
        p = fn('saveGeneratedWorkoutPlan')();
      } else if (MODE === 'edit') {
        sb._editWpId = 101;
        p = fn('saveEditedWorkoutPlan')();
      }
    } catch (e) { errors.push(MODE + ' save ' + i + ': ' + e.message); }
    await settle();
    // Re-read is in flight (held). The customer taps Home, then My Plan.
    r.heldAtTap = held.length;
    try { fn('nav')('portal-home'); } catch (e) { errors.push('inflight nav home: ' + e.message); }
    r.inflightHomeFirst = html_('home-workoutplan');
    await settle();
    r.inflightHomeSettled = html_('home-workoutplan');
    try { const q = fn('nav')('portal-plan'); } catch (e) { errors.push('inflight nav plan: ' + e.message); }
    r.inflightPlanFirst = html_('portal-plan-body');
    await settle();
    r.inflightPlanSettled = html_('portal-plan-body');
    // The re-read lands.
    release();
    try { if (p) await p; } catch (e) { errors.push(MODE + ' save await ' + i + ': ' + e.message); }
    await settle();
    r.afterPlan = html_('portal-plan-body');
    r.afterHome = html_('home-workoutplan');
    const calls = apiCalls.slice(mark);
    const writeIdx = calls.findIndex((c) => c.url.startsWith('/workout-plans') && (c.method === 'POST' || c.method === 'PUT'));
    r.calls = calls.map((c) => c.method + ' ' + c.url);
    r.portalAfterWrite = writeIdx >= 0 && calls.slice(writeIdx + 1).some((c) => c.url === '/portal/me');
    r.portalMeCount = calls.filter((c) => c.url === '/portal/me').length;
    r.aiCalls = calls.filter((c) => /\/ai\b|\/ai\/|generate|coach|anthropic|openai|grok/i.test(c.url)).map((c) => c.url);
    r.portalName = S.portalData && S.portalData.workoutPlan ? S.portalData.workoutPlan.workout_plan_name : null;
    r.mealKeptHome = html_('home-mealplan');
    r.nameField = String(el('wp-name').value);
    r.toasts = toasts.slice(tmark).map((t) => t.kind + ':' + t.msg);
    out.rounds.push(r);
    // Back to the Planner for the next save.
    try { fn('nav')('workout-plans'); } catch (e) { errors.push('nav planner: ' + e.message); }
    await settle();
    release();
    await settle();
  }
  // Later: the customer taps Home, then My Plan. No reload.
  try { fn('nav')('portal-home'); } catch (e) { errors.push('nav home: ' + e.message); }
  await settle();
  out.homeAfterNav = html_('home-workoutplan');
  try { fn('nav')('portal-plan'); } catch (e) { errors.push('nav plan: ' + e.message); }
  await settle();
  out.myPlanAfterNav = html_('portal-plan-body');
  out.reloads = reloads;
  out.errors = errors;
  process.stdout.write(JSON.stringify(out));
}
main().catch((e) => { process.stdout.write(JSON.stringify({ fatal: e.message, errors })); });
