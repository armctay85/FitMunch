'use strict';
/**
 * EQA FM-12/71 client harness (LOCKED, owned by Elite QA; commit unchanged, do not edit).
 * Runs the REAL public/app.html code and the REAL /js/*.js scripts app.html loads, in a child process.
 * Modes (EQA_MODE):
 *   "save"   runs saveGeneratedWorkoutPlan() with S_activeWorkoutPlan = EQA_PLAN and prints the POST body.
 *   "render" feeds EQA_PORTAL (the real GET /api/portal/me JSON) to loadPortalHome() and renderPortalPlan()
 *            (a full reload: S.portalData starts null) and prints the Home and My Plan HTML.
 * Interfaces relied on: app.html keeps API('<path>', {...}), S.portalData, S_activeWorkoutPlan,
 * saveGeneratedWorkoutPlan(), loadPortalHome(), renderPortalPlan(), escapeHtml(), calcStreak(),
 * readMealPlans(), savedPlanCardHtml(), ids home-workoutplan and portal-plan-body.
 * Any helper these call must be an app.html function or live in a /js/ file app.html loads.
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
const apiCalls = [];
const portal = process.env.EQA_PORTAL ? JSON.parse(process.env.EQA_PORTAL) : null;
const S = { user: { id: '00000000-0000-4000-8000-00000000c0de', name: 'EQA', role: 'client' }, token: 'eqa', portalData: null, goals: {} };
global.fetch = async (url) => ({ status: 200, ok: true, text: async () => JSON.stringify({ success: true, plans: [] }), json: async () => ({ success: true, plans: [] }) });
const toasts = [];
const sb = {
  S, document: global.document, currentView: '', S_activeWorkoutPlan: null, S_mealPlansCache: null,
  toast: (msg, kind) => { toasts.push({ msg: String(msg), kind: kind || 'ok' }); },
  API: async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    apiCalls.push({ url, method: (opts && opts.method) || 'GET', body });
    if (url === '/portal/me') return portal;
    if (url === '/workout-plans' && body) return { success: true, plan: { id: 1, ...body } };
    if (String(url).startsWith('/user/profile')) return { success: false };
    return { success: true };
  },
};
const scope = new Proxy(sb, {
  has(t, k) {
    if (k in t) return true;
    if (typeof k !== 'string' || k === 'undefined' || k === 'NaN' || k === 'Infinity') return false;
    try { if (vm.runInThisContext('typeof ' + k) !== 'undefined') return false; } catch (_) { return false; }
    return true; // unknown app global: inert stand-in
  },
  get(t, k) { if (k in t) return t[k]; if (k === Symbol.unscopables) return undefined; return deep(String(k)); },
  set(t, k, v) { t[k] = v; return true; },
});
function build(src, ret) { return new Function('__s', 'with (__s) { ' + src + '\n return ' + ret + '; }')(scope); }
// Fallback for functions whose body holds regex literals with quotes (e.g. escapeHtml): from the
// declaration to the first line that is exactly "}".
function lineSource(name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
  const m = re.exec(html);
  if (!m) throw new Error('app.html has no function ' + name);
  const end = html.indexOf('\n}\n', m.index);
  if (end < 0) throw new Error('no end for ' + name);
  return html.slice(m.index, end + 2);
}
const HELPERS = ['escapeHtml', 'calcStreak', 'readMealPlans', 'savedPlanCardHtml'];
function withHelpers(names) {
  const srcs = HELPERS.concat(names).map((n) => { try { return fnSource(n); } catch (e) { return lineSource(n); } });
  return srcs.join('\n');
}

async function main() {
  const out = { loadErrors };
  const mode = process.env.EQA_MODE || 'render';
  if (mode === 'save') {
    sb.S_activeWorkoutPlan = JSON.parse(process.env.EQA_PLAN);
    const save = build(withHelpers(['saveGeneratedWorkoutPlan']), 'saveGeneratedWorkoutPlan');
    await save();
    const post = apiCalls.find((c) => c.url === '/workout-plans' && c.method === 'POST');
    out.body = post ? post.body : null;
    out.toasts = toasts;
    process.stdout.write(JSON.stringify(out));
    return;
  }
  // render: a full reload, so nothing is cached client side.
  S.portalData = null;
  const home = build(withHelpers(['loadPortalHome']), 'loadPortalHome');
  await home().catch((e) => { out.homeError = e.message; });
  out.homeWorkoutHtml = String(el('home-workoutplan').innerHTML || '');
  sb.currentView = 'portal-plan';
  const plan = build(withHelpers(['renderPortalPlan']), 'renderPortalPlan');
  await plan().catch((e) => { out.planError = e.message; });
  out.myPlanHtml = String(el('portal-plan-body').innerHTML || '');
  process.stdout.write(JSON.stringify(out));
}
main().catch((e) => { process.stdout.write(JSON.stringify({ fatal: e.message })); });
