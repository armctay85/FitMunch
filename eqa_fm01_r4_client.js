'use strict';
/**
 * EQA FM-01 r4 client harness (LOCKED, owned by Elite QA, 2 Dec 2026; commit UNCHANGED at repo root, do not edit). Derived from eqa_fm01_r3b_client.js.
 * Runs the REAL public/app.html functions (generateMealPlan, the poll, renderMealPlan, paintHomeMealCard, renderPortalPlan, nav)
 * against a fake API. Timers inside app code are compressed (every wait is at most 5ms) so a 90s poll runs in well under a second.
 * r4 server contract the fake API follows: a generate while the user's previous job is still pending returns the SAME job (same id, same basic week);
 * GET /meal-plan/jobs/<id> answers pending / done; any GET /meal-plan/jobs, /meal-plan/jobs/active|latest|current|pending answers the user's latest job.
 * EQA_SCENARIO (r4 adds reload, tap2):
 *   reload    generate -> basic week, job pending; the page is reloaded (all app state and the DOM are gone, sessionStorage/localStorage survive,
 *             timers from the old page are dead); the customer opens Home, then Meal Planner, then My Plan. The AI week must arrive without a new job.
 *   tap2      generate twice within the window (server reuses the job); the customer ends on one consistent week, one job.
 *   ai        generate -> basic week; the job is pending twice, then done with a 7-day AI week.
 *   builder   generate -> basic week; the job ends as builder (e.g. 429 after the retry): basic stays, never an AI label.
 *   lost      generate -> basic week; every job read is 404 (job on a dead instance): the poll must stop, basic stays.
 *   pending   generate -> basic week; the job is pending forever: the poll must stop, basic stays.
 *   twice     two generates; the FIRST job lands an AI week after the second generate: screens show the second week only.
 *   inflight  an older saved week exists; generate, then Home and My Plan are tapped while the job is pending, then the AI week lands
 *             while My Plan is open.
 * Prints one JSON object on stdout.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = process.env.EQA_REPO || __dirname;
const SCEN = process.env.EQA_SCENARIO || 'ai';

function deep(name) {
  const f = function () { return deep(name + '()'); };
  return new Proxy(f, { get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : k === 'length' ? 0 : deep(name + '.' + String(k))), apply: () => deep(name + '()'), construct: () => deep('new ' + name) });
}
function strip(h) { return String(h || '').replace(/<[^>]*>/g, ' '); }
function mk(id) {
  const node = { id, value: '', _text: '', innerHTML: '', disabled: false, hidden: false, checked: false, dataset: {}, style: {}, children: [], parentNode: null, className: '', onclick: null,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {}, getAttribute() { return null; }, removeAttribute() {}, addEventListener() {}, removeEventListener() {},
    append(...xs) { for (const x of xs) { if (x && typeof x === 'object') { x.parentNode = node; node.children.push(x); } else node._text += String(x); } },
    appendChild(x) { node.append(x); return x; }, prepend(...xs) { node.append(...xs); },
    remove() { if (node.parentNode) node.parentNode.children = node.parentNode.children.filter((c) => c !== node); node.parentNode = null; },
    insertAdjacentElement(_, x) { if (node.parentNode) node.parentNode.append(x); else node.append(x); return x; },
    insertAdjacentHTML(_, h) { node.innerHTML += h; },
    querySelector() { return null; }, querySelectorAll() { return []; }, focus() {}, blur() {}, closest() { return null; }, scrollIntoView() {},
  };
  Object.defineProperty(node, 'textContent', { get() { return node._text + node.children.map((c) => c.textContent).join(' '); }, set(v) { node._text = String(v); node.children = []; node.innerHTML = ''; } });
  return node;
}
const els = {};
function byId(id) { if (!els[id]) els[id] = mk(id); return els[id]; }
const created = [];
global.window = global; global.self = global;
global.document = { getElementById: byId, querySelector: () => null, querySelectorAll: () => [], createElement: (t) => { const n = mk(''); created.push(n); Object.defineProperty(n, 'id', { set(v) { this._id = v; if (v) els[v] = n; }, get() { return this._id; } }); return n; },
  addEventListener() {}, removeEventListener() {}, body: byId('body'), documentElement: byId('html'), readyState: 'complete', cookie: '' };
const store = {};
global.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
global.sessionStorage = global.localStorage;
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'eqa', language: 'en-AU', languages: ['en-AU'] }, configurable: true }); } catch (_) {}
global.location = { href: 'https://fitmunch.com.au/app.html', pathname: '/app.html', search: '', hash: '', origin: 'https://fitmunch.com.au' };
global.addEventListener = () => {}; global.removeEventListener = () => {};
global.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
global.requestAnimationFrame = (f) => setTimeout(f, 0);

const html = fs.readFileSync(path.join(ROOT, 'public/app.html'), 'utf8');
const loadErrors = [];
for (const m of html.matchAll(/<script[^>]*\ssrc="\/js\/([\w.-]+\.js)(?:\?[^"]*)?"[^>]*><\/script>/g)) {
  if (/chart|\.min\.js$/.test(m[1])) continue;
  const file = path.join(ROOT, 'public/js', m[1]);
  if (!fs.existsSync(file)) continue;
  try { vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file }); } catch (e) { loadErrors.push(m[1] + ': ' + e.message); }
}
function skipString(s, i) { const q = s[i]; i++; while (i < s.length) { const c = s[i]; if (c === '\\') { i += 2; continue; } if (q === '`' && c === '$' && s[i + 1] === '{') { i = matchClose(s, i + 1) + 1; continue; } if (c === q) return i + 1; i++; } return i; }
function matchClose(s, open) {
  const pairs = { '{': '}', '(': ')', '[': ']' }; const stack = [pairs[s[open]]]; let i = open + 1;
  while (i < s.length) { const c = s[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(s, i); continue; }
    if (c === '/' && s[i + 1] === '/') { const n = s.indexOf('\n', i); i = n < 0 ? s.length : n; continue; }
    if (c === '/' && s[i + 1] === '*') { const n = s.indexOf('*/', i + 2); i = n < 0 ? s.length : n + 2; continue; }
    if (pairs[c]) stack.push(pairs[c]); else if (c === stack[stack.length - 1]) { stack.pop(); if (!stack.length) return i; }
    i++; }
  throw new Error('unbalanced from ' + open);
}
function fnSource(name) {
  const m = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(').exec(html);
  if (!m) throw new Error('app.html has no function ' + name);
  const bodyOpen = html.indexOf('{', matchClose(html, m.index + m[0].length - 1));
  return html.slice(m.index, matchClose(html, bodyOpen) + 1);
}
function lineSource(name) {
  const m = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(').exec(html);
  if (!m) throw new Error('app.html has no function ' + name);
  const end = html.indexOf('\n}\n', m.index); if (end < 0) throw new Error('no end for ' + name);
  return html.slice(m.index, end + 2);
}
function sourceOf(n) { try { return fnSource(n); } catch (e) { return lineSource(n); } }

// ---- fake API -------------------------------------------------------------------------------
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const meal = (n, c) => ({ name: n, ingredients: [{ item: 'Rice', qty: '150g' }], calories: c, protein: 30, carbs: 50, fat: 10 });
function week(name, tag) { return { planName: name, summary: tag + ' summary', avgDailyCalories: 2000, avgDailyProtein: 120,
  days: DAYS.map((day) => ({ day, meals: { breakfast: meal(tag + ' oats', 500), lunch: meal(tag + ' bowl', 600), dinner: meal(tag + ' curry', 700), snack: meal(tag + ' fruit', 200) } })) }; }
const BASIC_NOTICE = "This is a basic plan from our food database, built to your targets. It didn't use an AI credit.";
const apiCalls = []; const toasts = []; const errors = []; let reloads = 0; let genN = 0;
global.location.reload = () => { reloads++; };
const jobState = {}; // id -> { polls, script }
function jobAnswer(id) {
  const j = jobState[id]; if (!j) return { __status: 404, success: false, error: 'not found' };
  j.polls++;
  if (SCEN === 'lost') return { __status: 404, success: false, error: 'That meal plan job was not found.' };
  if (SCEN === 'tap2' && postsN < 2) return { success: true, jobId: id, status: 'pending', source: 'builder', plan: j.basic, notice: BASIC_NOTICE };
  if (SCEN === 'reload' && !didReload) return { success: true, jobId: id, status: 'pending', source: 'builder', plan: j.basic, notice: BASIC_NOTICE };
  if (SCEN === 'pending') return { success: true, jobId: id, status: 'pending', source: 'builder', plan: j.basic, notice: BASIC_NOTICE };
  if (j.releaseAt && genN < j.releaseAt) return { success: true, jobId: id, status: 'pending', source: 'builder', plan: j.basic, notice: BASIC_NOTICE };
  if (j.polls <= 2) return { success: true, jobId: id, status: 'pending', source: 'builder', plan: j.basic, notice: BASIC_NOTICE };
  if (SCEN === 'builder') return { success: true, jobId: id, status: 'done', source: 'builder', plan: j.basic, notice: BASIC_NOTICE };
  if (j.holdUntil && !j.holdUntil()) return { success: true, jobId: id, status: 'pending', source: 'builder', plan: j.basic, notice: BASIC_NOTICE };
  return { success: true, jobId: id, status: 'done', source: 'ai', plan: j.ai, provider: 'xai' };
}
const S = { user: { id: 'u-eqa', name: 'EQA', role: 'client' }, token: 'eqa', portalData: { pt: null, mealPlan: null, workoutPlan: null, recentMeals: [], recentWorkouts: [], shoppingLists: [], favourites: [] },
  goals: { targetCalories: 2000, targetProtein: 120, fitnessGoal: 'maintain' }, workoutPlans: [], mealPlans: [], clients: [] };
let savedPlans = [];
if (SCEN === 'inflight') {
  S.portalData.mealPlan = { id: 7, meal_plan_name: 'EQA OLD SAVED WEEK', plan_type: 'meal', total_calories: 1800, meals: [] };
  savedPlans = [{ id: 7, name: 'EQA OLD SAVED WEEK', plan_type: 'meal', total_calories: 1800, plan_data: week('EQA OLD SAVED WEEK', 'OLD'), created_at: '2026-11-30T00:00:00Z' }];
}
let releaseInflight = false;
let jobsCreated = 0; let postsN = 0; let didReload = false;
global.fetch = async () => ({ status: 200, ok: true, text: async () => '{"success":true}', json: async () => ({ success: true }) });
let epoch = 0;
const CORE = ['S', 'document', 'API', 'toast', 'showErr', 'saveDietFilters', 'setTimeout'];
const sb = {
  S, document: global.document, currentView: 'meal-plans', moreOpen: false, OB: undefined,
  S_generatedWeek: null, S_mealJobToken: 0, S_homePlanEmpty: null, S_homeWeek: null, S_activePlan: null, S_filters: { seen: true },
  setTimeout: (f, ms) => { const e = epoch; return setTimeout(() => { if (e === epoch) f(); }, Math.min(Number(ms) || 0, 5)); },
  toast: (msg, kind) => { toasts.push((kind || 'ok') + ':' + String(msg)); },
  showErr: (m) => errors.push('showErr ' + m),
  saveDietFilters: async () => ({ ok: true }),
  API: async (url, opts) => {
    const method = (opts && opts.method) || 'GET'; const u = String(url);
    apiCalls.push(method + ' ' + u);
    if (u === '/meal-plan/generate' && method === 'POST') {
      postsN++;
      const pend = Object.keys(jobState).map((k) => ({ k, j: jobState[k] })).filter((x) => !x.j.delivered).pop();
      if (pend && SCEN !== 'twice') { return { success: true, plan: pend.j.basic, source: 'builder', notice: BASIC_NOTICE, job: { id: pend.k, status: 'pending' }, remaining: 10 }; }
      genN++; jobsCreated++; const id = ('eqa' + genN).padEnd(32, '0').replace(/[^a-f0-9]/g, 'e');
      const basic = week('EQA BASIC WEEK ' + genN, 'BASIC' + genN); const ai = week('EQA AI WEEK ' + genN, 'AI' + genN);
      jobState[id] = { polls: 0, basic, ai };
      if (SCEN === 'twice' && genN === 1) jobState[id].releaseAt = 2; // first job only lands after the second generate
      if (SCEN === 'twice' && genN === 2) jobState[id].holdUntil = () => false; // second job stays pending: the first must not paint
      if (SCEN === 'inflight') jobState[id].holdUntil = () => releaseInflight;
      return { success: true, plan: basic, source: 'builder', notice: BASIC_NOTICE, job: { id, status: 'pending' }, remaining: 10 };
    }
    const jl = /^\/meal-plan\/jobs\/?(?:active|latest|current|pending)?(?:[?#].*)?$/.exec(u);
    if (jl) { const ids = Object.keys(jobState); if (!ids.length) return { success: false, error: 'none' }; const id = ids[ids.length - 1]; const a = jobAnswer(id); if (a.__status === 404) return { success: false, error: a.error }; return { ...a, job: { id, status: a.status } }; }
    const jm = /^\/meal-plan\/jobs\/([^/?#]+)$/.exec(u);
    if (jm) { const a = jobAnswer(jm[1]); if (a.__status === 404) return { success: false, error: a.error }; if (a.status === 'done' && jobState[jm[1]]) jobState[jm[1]].delivered = true; return a; }
    if (u === '/portal/me') return { success: true, ...S.portalData };
    if (u.startsWith('/meal-plans') && method === 'GET') return { success: true, plans: savedPlans };
    if (u.startsWith('/user/profile')) return { success: true, profile: { dietaryPreferences: [], allergies: [] } };
    return { success: true, plans: [] };
  },
};
const scope = new Proxy(sb, {
  has(t, k) {
    if (k in t) return true;
    if (typeof k !== 'string' || k === 'undefined' || k === 'NaN' || k === 'Infinity') return false;
    if (/^[A-Za-z_$][\w$]*$/.test(k) && new RegExp('(?:async\\s+)?function\\s+' + k.replace(/[$]/g, '\\$') + '\\s*\\(').test(html)) {
      try { t[k] = build(sourceOf(k), k); return true; } catch (e) { errors.push('load ' + k + ': ' + e.message); }
    }
    try { if (vm.runInThisContext('typeof ' + k) !== 'undefined') return false; } catch (_) { return false; }
    return true;
  },
  get(t, k) { if (k in t) return t[k]; if (k === Symbol.unscopables) return undefined; return deep(String(k)); },
  set(t, k, v) { t[k] = v; return true; },
});
function build(src, ret) { return new Function('__s', 'with (__s) { ' + src + '\n return ' + ret + '; }')(scope); }
function fn(name) { if (!(name in sb)) scope[name] = build(sourceOf(name), name); return sb[name]; }
const tick = () => new Promise((r) => setTimeout(r, 2));
async function settle(n = 40) { for (let i = 0; i < n; i++) await tick(); }
async function untilQuiet(maxMs = 4000) { const t0 = Date.now(); let last = -1; while (Date.now() - t0 < maxMs) { await settle(20); if (apiCalls.length === last) return; last = apiCalls.length; } }
function screens() {
  const notice = byId('mp-plan-notice');
  return {
    planner: { name: byId('mp-plan-name').textContent, notice: notice.style.display === 'none' ? '' : notice.textContent },
    home: byId('home-mealplan').textContent + ' ' + strip(byId('home-mealplan').innerHTML),
    myPlan: strip(byId('portal-plan-body').innerHTML) + ' ' + byId('portal-plan-body').textContent,
  };
}
function initState() {
  for (const m of html.matchAll(/^(?:let|var)\s+([A-Za-z_$][\w$]*)\s*(?:=\s*([^;\n]*?))?\s*;\s*$/gm)) {
    const name = m[1]; if (name in sb) continue;
    const init = (m[2] || 'null').trim();
    sb[name] = /^(null|true|false|-?\d+(\.\d+)?|'[^']*'|"[^"]*"|\[\]|\{\})$/.test(init) ? new Function('return ' + init)() : null;
  }
}
function reloadPage() {
  epoch++; reloads++; didReload = true;
  for (const k of Object.keys(sb)) if (!CORE.includes(k)) delete sb[k];
  for (const k of Object.keys(els)) delete els[k];
  sb.currentView = ''; sb.moreOpen = false; sb.S_filters = { seen: true }; sb.OB = undefined;
  initState();
}
async function generate() { const p = fn('generateMealPlan')(); await p; await settle(5); }
async function main() {
  initState();
  const out = { scenario: SCEN, loadErrors, frames: {} };
  await generate();
  out.frames.afterGenerate = screens();
  if (SCEN === 'twice') { await settle(10); await generate(); out.frames.afterSecondGenerate = screens(); }
  if (SCEN === 'tap2') { await settle(3); await generate(); out.frames.afterSecondTap = screens(); }
  if (SCEN === 'reload') {
    out.frames.beforeReload = screens();
    reloadPage(); reloads--; out.pageReloads = 1;
    out.frames.afterReloadBlank = screens();
    try { fn('nav')('portal-home'); } catch (e) { errors.push('nav home: ' + e.message); }
    await settle(10); out.frames.reloadHome = screens();
    try { fn('nav')('meal-plans'); } catch (e) { errors.push('nav planner: ' + e.message); }
    await settle(10); out.frames.reloadPlanner = screens();
  }
  if (SCEN === 'inflight') {
    try { fn('nav')('portal-home'); } catch (e) { errors.push('nav home: ' + e.message); }
    await settle(10); out.frames.inflightHome = screens();
    try { fn('nav')('portal-plan'); } catch (e) { errors.push('nav plan: ' + e.message); }
    await settle(10); out.frames.inflightPlan = screens();
    releaseInflight = true;
  }
  await untilQuiet();
  out.frames.final = screens();
  // Later, no reload: the customer taps Home, then My Plan.
  try { fn('nav')('portal-home'); } catch (e) { errors.push('nav home: ' + e.message); }
  await settle(10); out.frames.homeAfterNav = screens();
  try { fn('nav')('portal-plan'); } catch (e) { errors.push('nav plan: ' + e.message); }
  await settle(10); out.frames.myPlanAfterNav = screens();
  if (SCEN === 'inflight') out.viewAtEnd = sb.currentView;
  out.jobPolls = apiCalls.filter((c) => /\/meal-plan\/jobs\//.test(c)).length;
  out.jobsCreated = jobsCreated;
  out.generatePosts = apiCalls.filter((c) => c === 'POST /meal-plan/generate').length;
  out.callsSettled = true;
  out.reloads = SCEN === 'reload' ? 0 : reloads; out.toasts = toasts; out.errors = errors;
  process.stdout.write(JSON.stringify(out));
}
main().catch((e) => { process.stdout.write(JSON.stringify({ fatal: e && e.stack, errors })); });
