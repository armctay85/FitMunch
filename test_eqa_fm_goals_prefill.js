/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA fm-goals-dairy locked tests: Edit goals kcal and protein prefill (owned by Elite QA, Sun 6 Dec 2026;
 * commit unchanged; do not edit, skip, loosen or delete). Companion to test_eqa_fm_goal_type_prefill.js (unchanged).
 * Brief: /workspace/desk/ops/store-staging/fm-goals-dairy/fm-goals-dairy-brief-2026-12-06.md section 4 (G-A to G-G).
 * Promise: opening Edit on a profile with saved targets fills #goal-calories and #goal-protein with those numbers,
 * leaves #goal-weight empty, keeps #goal-type on the saved goal, and a Save with no field edits posts the same
 * numbers (no /progress/log). First-time or no-targets stays blank and still toasts "Enter calorie and protein targets".
 * A typed or cleared field is not overwritten by a late profile load. Invalid targets never write "NaN" or 0.
 * Allowed code: public/app.html (prefill only) plus this file and its testMatch line.
 * Harness: the same child-process, real app.html, real Edit button model as test_eqa_fm_goal_type_prefill.js.
 * Every behavioural case runs twice in separate child processes and both runs must agree.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.EQA_REPO || __dirname;
const CHILD = process.env.EQA_GT_CHILD === '1';

/* =========================================================== child: the harness =========================================================== */
function child() {
  const html = fs.readFileSync(path.join(ROOT, 'public/app.html'), 'utf8');
  const cs = JSON.parse(process.env.EQA_GT_CASE);
  const errors = [];
  const apiCalls = [];
    const toasts = [];
  const saves = [];
  const payloads = [];

  function deep(name) {
    const f = function () { return deep(name + '()'); };
    return new Proxy(f, {
      get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : k === 'length' ? 0 : deep(name + '.' + String(k))),
      apply: () => deep(name + '()'),
      construct: () => deep('new ' + name),
    });
  }
  const els = {};
  function baseEl(id) {
    const listeners = {};
    return { id, value: '', textContent: '', innerHTML: '', disabled: false, checked: false, dataset: {}, style: {}, onchange: null, oninput: null,
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      setAttribute() {}, getAttribute() { return null; }, removeAttribute() {}, removeEventListener() {},
      addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
      dispatchEvent(ev) { fireListeners(this, listeners, ev); return true; },
      _listeners: listeners,
      appendChild(x) { return x; }, querySelector() { return null; }, querySelectorAll() { return []; }, focus() {}, blur() {}, closest() { return null; } };
  }
  function fireListeners(elm, listeners, ev) {
    (listeners[ev.type] || []).slice().forEach((fn) => { try { fn.call(elm, ev); } catch (e) { errors.push('listener ' + ev.type + ': ' + e.message); } });
  }
  function wrapProxy(o) {
    return new Proxy(o, { get: (t, k) => (k in t ? t[k] : (k === 'then' ? undefined : deep('el.' + String(k)))) });
  }
  function selectFromHtml(id) {
    const m = new RegExp('<select\\b([^>]*)\\bid="' + id + '"([^>]*)>([\\s\\S]*?)</select>').exec(html);
    if (!m) return null;
    const attrs = m[1] + ' ' + m[2];
    const options = [...m[3].matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/g)].map((o) => ({
      value: (/value="([^"]*)"/.exec(o[1]) || [, o[2].trim()])[1], text: o[2].trim(), selected: /\bselected\b/.test(o[1]) }));
    const o = baseEl(id);
    o.options = options;
    let idx = Math.max(0, options.findIndex((x) => x.selected));
    Object.defineProperty(o, 'value', {
      get: () => (idx >= 0 && options[idx] ? options[idx].value : ''),
      set: (v) => { idx = options.findIndex((x) => x.value === String(v)); },
    });
    Object.defineProperty(o, 'selectedIndex', { get: () => idx, set: (n) => { idx = n >= 0 && n < options.length ? n : -1; } });
    o._inline = {};
    for (const t of ['change', 'input']) { const a = new RegExp('\\son' + t + '="([^"]*)"').exec(attrs); if (a) o._inline[t] = a[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'); }
    return o;
  }
  function inputFromHtml(id) {
    const m = new RegExp('<input\\b([^>]*\\bid="' + id + '"[^>]*)>' ).exec(html);
    if (!m) return null;
    const o = baseEl(id);
    o._inline = {};
    for (const t of ['change', 'input']) { const a = new RegExp('\\son' + t + '="([^"]*)"').exec(m[1]); if (a) o._inline[t] = a[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'); }
    return o;
  }
  function el(id) {
    if (!els[id]) {
      const sel = /^(goal-type|wpg-goal)$/.test(id) ? selectFromHtml(id) : (/^(goal-calories|goal-protein|goal-weight)$/.test(id) ? inputFromHtml(id) : null);
      els[id] = wrapProxy(sel || baseEl(id));
    }
    return els[id];
  }
  const store = {};
  const docListeners = {};
  let captureDoc = null;
  global.window = global; global.self = global;
  global.document = { getElementById: el, querySelector: () => null, querySelectorAll: () => [], createElement: (t) => el('new-' + t + Math.random()),
    addEventListener(type, fn) { if (captureDoc) captureDoc.push({ type, fn }); (docListeners[type] = docListeners[type] || []).push(fn); },
    removeEventListener() {}, body: el('body'), documentElement: el('html'), readyState: 'complete', cookie: '' };
  global.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  global.sessionStorage = global.localStorage;
  try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'eqa', language: 'en-AU', languages: ['en-AU'] }, configurable: true }); } catch (_) {}
  global.location = { href: 'https://fitmunch.com.au/app.html', pathname: '/app.html', search: '', hash: '', origin: 'https://fitmunch.com.au', reload() {} };
  global.addEventListener = () => {}; global.removeEventListener = () => {};
  global.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  global.requestAnimationFrame = (f) => setTimeout(f, 0);
  global.fetch = async () => ({ status: 200, ok: true, text: async () => '{"success":true}', json: async () => ({ success: true }) });

  for (const m of html.matchAll(/<script[^>]*\ssrc="\/js\/([\w.-]+\.js)(?:\?[^"]*)?"[^>]*><\/script>/g)) {
    if (/chart|\.min\.js$/.test(m[1])) continue;
    const file = path.join(ROOT, 'public/js', m[1]);
    if (!fs.existsSync(file)) continue;
    try { vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file }); } catch (e) { /* app helper scripts; not under test */ }
  }

  function skipString(s, i) {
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
  function regexStart(s, i) { // s[i] is '/', not a comment: is it a regex literal (not a division)?
    let k = i - 1; while (k >= 0 && /\s/.test(s[k])) k--;
    if (k < 0) return true;
    if (/[(,=:\[!&|?{};+\-*%<~^]/.test(s[k])) return true;
    if (s[k] === '>' && s[k - 1] === '=') return true;
    return /(?:^|[^\w$])(?:return|typeof|case|in|of)$/.test(s.slice(Math.max(0, k - 6), k + 1));
  }
  function regexEnd(s, i) { // returns index after the closing / and flags
    let j = i + 1; let cls = false;
    while (j < s.length) {
      const c = s[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '\n') return i + 1;
      if (cls) { if (c === ']') cls = false; } else if (c === '[') cls = true; else if (c === '/') { j++; while (/[a-z]/.test(s[j] || '')) j++; return j; }
      j++;
    }
    return i + 1;
  }
  function matchClose(s, open) {
    const pairs = { '{': '}', '(': ')', '[': ']' };
    const stack = [pairs[s[open]]];
    let i = open + 1;
    while (i < s.length) {
      const c = s[i];
      if (c === '"' || c === "'" || c === '`') { i = skipString(s, i); continue; }
      if (c === '/' && s[i + 1] === '/') { const n = s.indexOf('\n', i); i = n < 0 ? s.length : n; continue; }
      if (c === '/' && s[i + 1] === '*') { const n = s.indexOf('*/', i + 2); i = n < 0 ? s.length : n + 2; continue; }
      if (c === '/' && regexStart(s, i)) { i = regexEnd(s, i); continue; }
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
  function lineSource(name) {
    const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
    const m = re.exec(html);
    if (!m) throw new Error('app.html has no function ' + name);
    const end = html.indexOf('\n}\n', m.index);
    if (end < 0) throw new Error('no end for ' + name);
    return html.slice(m.index, end + 2);
  }
  function sourceOf(n) { try { return fnSource(n); } catch (e) { return lineSource(n); } }

  // top-level statements of app.html's inline scripts (declarations are lazy, goal-type hooks run on load)
  function topLevel(src) {
    const out = [];
    let i = 0;
    const n = src.length;
    const isWs = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
    while (i < n) {
      while (i < n && isWs(src[i])) i++;
      if (src[i] === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); i = e < 0 ? n : e; continue; }
      if (src[i] === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
      if (i >= n) break;
      const start = i;
      let j = i;
      let end = -1;
      while (j < n) {
        const c = src[j];
        if (c === '"' || c === "'" || c === '`') { j = skipString(src, j); continue; }
        if (c === '/' && src[j + 1] === '/') { const e = src.indexOf('\n', j); j = e < 0 ? n : e; continue; }
        if (c === '/' && src[j + 1] === '*') { const e = src.indexOf('*/', j + 2); j = e < 0 ? n : e + 2; continue; }
        if (c === '/' && regexStart(src, j)) { j = regexEnd(src, j); continue; }
        if (c === '{' || c === '(' || c === '[') { j = matchClose(src, j) + 1; continue; }
        if (c === ';') { end = j + 1; break; }
        if (c === '\n') {
          const prev = src.slice(start, j).trimEnd().slice(-1);
          if (/[})\]'"`\w]/.test(prev)) {
            let k = j; while (k < n && isWs(src[k])) k++;
            const rest = src.slice(k, k + 8);
            if (k >= n || /^\/[/*]/.test(rest) || !(/^[.?:,+\-*/&|=(\[)}<>]/.test(rest) || /^(else|catch|finally)\b/.test(rest))) { end = j; break; }
          }
        }
        j++;
      }
      if (end < 0) end = j;
      out.push(src.slice(start, end).trim());
      i = end;
    }
    return out;
  }
  const inline = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const topStmts = [];
  try { inline.forEach((s) => topLevel(s).forEach((t) => topStmts.push(t))); } catch (e) { errors.push('toplevel scan: ' + e.message); }
  const topVars = {};
  const hooks = [];
  for (const t of topStmts) {
    const d = /^(?:let|const|var)\s+([A-Za-z_$][\w$]*)\s*(=|;|,|$)/.exec(t);
    if (d && !/^(?:let|const|var)\s*[[{]/.test(t)) {
      // single or comma list of simple declarators
      const body = t.replace(/^(?:let|const|var)\s+/, '').replace(/;\s*$/, '');
      const parts = []; let depth = 0; let last = 0;
      for (let q = 0; q < body.length; q++) {
        const c = body[q];
        if (c === '"' || c === "'" || c === '`') { q = skipString(body, q) - 1; continue; }
        if (c === '{' || c === '(' || c === '[') { q = matchClose(body, q); continue; }
        if (c === ',' && depth === 0) { parts.push(body.slice(last, q)); last = q + 1; }
      }
      parts.push(body.slice(last));
      parts.forEach((p) => { const nm = /^\s*([A-Za-z_$][\w$]*)\s*(=([\s\S]*))?$/.exec(p); if (nm) topVars[nm[1]] = nm[3] === undefined ? 'undefined' : nm[3]; });
    } else if (/goal-type|goal_type|goalType|goal-calories|goal-protein|goalCal|goalProtein|modal-goals/.test(t) && !/^(?:async\s+)?function\b/.test(t)) {
      hooks.push(t);
    }
  }

  const USER = '00000000-0000-4000-8000-0000000000aa';
  const S = { user: { id: USER, name: 'EQA Customer', role: 'client' }, token: 'eqa', portalData: null, goals: null, workoutPlans: [], mealPlans: [], clients: [] };
  let serverGoal = cs.profile;
  const sb = {
    S, document: global.document, currentView: '', S_activeWorkoutPlan: null, S_mealPlansCache: null, moreOpen: false,
    toast: (msg, kind) => { toasts.push((kind || 'ok') + ':' + String(msg)); },
    API: async (url, opts) => {
      const u = String(url);
      const method = (opts && opts.method) || 'GET';
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      apiCalls.push(method + ' ' + u);
      if (u === '/ai/workout-plan' && method === 'POST') {
        payloads.push(body);
        return { success: true, plan: { planName: 'EQA Program', summary: 'EQA', workouts: [{ day: 1, name: 'Squat', sets: 3, reps: '10' }] }, notice: '' };
      }
      if (u === '/user/profile' && method === 'POST') {
        saves.push(body);
        if (body && body.fitnessGoal !== undefined) serverGoal = body.fitnessGoal;
        return { success: true };
      }
      if (u.startsWith('/user/profile/') && method === 'GET') {
        if (serverGoal === 'THROW') throw new Error('network down');
        if (serverGoal === 'FAIL') return { success: false };
        return { success: true, profile: { fitnessGoal: serverGoal, targetCalories: cs.calories, targetProtein: cs.protein, targetCarbs: 200, targetFat: 70, dietaryPreferences: [] } };
      }
      if (u === '/portal/me') return { success: true, pt: null, mealPlan: null, recentMeals: [], recentWorkouts: [], shoppingLists: [], favourites: [], workoutPlan: null };
      if (u.startsWith('/workout-plans') && method === 'GET') return { success: true, plans: [] };
      if (u.startsWith('/meal-plans') && method === 'GET') return { success: true, plans: [] };
      return { success: true };
    },
  };
  const initDone = {};
  function evalDecl(k) {
    initDone[k] = true; sb[k] = undefined;
    try { sb[k] = new Function('__s', 'with (__s) { return (' + topVars[k] + '\n); }')(scope); } catch (e) { sb[k] = undefined; }
  }
  const scope = new Proxy(sb, {
    has(t, k) {
      if (k in t) return true;
      if (typeof k !== 'string' || k === 'undefined' || k === 'NaN' || k === 'Infinity') return false;
      if (Object.prototype.hasOwnProperty.call(topVars, k) && !initDone[k]) { evalDecl(k); return true; }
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
  async function settle() { for (let i = 0; i < 30; i++) { await new Promise((r) => setImmediate(r)); await new Promise((r) => setTimeout(r, 0)); } }

  const goalEl = () => el('goal-type');
  function userPick(v) {
    const g = goalEl();
    g.value = v;
    const mk = (type) => ({ type, target: g, currentTarget: g, isTrusted: true, bubbles: true });
    for (const type of ['input', 'change']) {
      const ev = mk(type);
      if (g._inline[type]) { try { new Function('__s', 'event', 'with (__s) { ' + g._inline[type] + '\n }').call(g, scope, ev); } catch (e) { errors.push('inline ' + type + ': ' + e.message); } }
      if (typeof g['on' + type] === 'function' && g['on' + type] !== null) { try { g['on' + type].call(g, ev); } catch (e) { errors.push('on' + type + ': ' + e.message); } }
      g.dispatchEvent(ev);
    }
  }
  function userType(id, value) {
    const g = el(id);
    g.value = value;
    const mk = (type) => ({ type, target: g, currentTarget: g, isTrusted: true, bubbles: true });
    for (const type of ['input', 'change']) {
      const ev = mk(type);
      if (g._inline && g._inline[type]) { try { new Function('__s', 'event', 'with (__s) { ' + g._inline[type] + '\n }').call(g, scope, ev); } catch (e) { errors.push('inline ' + id + ' ' + type + ': ' + e.message); } }
      if (typeof g['on' + type] === 'function' && g['on' + type] !== null) { try { g['on' + type].call(g, ev); } catch (e) { errors.push('on' + type + ': ' + e.message); } }
      g.dispatchEvent(ev);
    }
  }

  async function main() {
    const out = { steps: [], saves, errors, toasts, apiCalls, editFound: [] };
    out.initial = goalEl().value;
    out.options = goalEl().options.map((o) => o.value + '|' + o.text);
    out.scan = { vars: Object.keys(topVars).length, hasActivePlanVar: Object.prototype.hasOwnProperty.call(topVars, 'S_activeWorkoutPlan') };
    const cap = [];
    captureDoc = cap;
    for (const h of hooks) { try { new Function('__s', 'with (__s) { ' + h + '\n }')(scope); } catch (e) { errors.push('hook: ' + e.message); } }
    captureDoc = null;
    for (const c of cap) if (c.type === 'DOMContentLoaded' || c.type === 'load') { try { await c.fn.call(global.document, { type: c.type }); } catch (e) { errors.push('onload hook: ' + e.message); } }
    await settle();
    const dec = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    for (const op of cs.ops) {
      try {
        if (op === 'load') { await fn('loadPortalHome')(); }
        else if (op === 'edit') {
          // the customer taps Edit on the Home goal banner (the real rendered button)
          const banner = String(el('portal-goal-banner').innerHTML || '');
          const m = /<button\b[^>]*\bonclick="([^"]*)"[^>]*>\s*Edit\s*<\/button>/.exec(banner);
          out.editFound.push(!!m);
          if (m) await new Function('__s', 'with (__s) { return (async () => { ' + dec(m[1]) + '\n })(); }')(scope);
        }
        else if (op === 'close') { fn('closeModal')('modal-goals'); }
        else if (op === 'openDirect') { fn('openModal')('modal-goals'); }
        else if (op.startsWith('pick:')) { userPick(op.slice(5)); }
        else if (op.startsWith('profile:')) { serverGoal = op.slice(8); }
        else if (op === 'type') { userType('goal-calories', String(cs.calories ?? 2100)); userType('goal-protein', String(cs.protein ?? 150)); }
        else if (op.startsWith('typeCal:')) { userType('goal-calories', op.slice(8)); }
        else if (op.startsWith('typePro:')) { userType('goal-protein', op.slice(8)); }
        else if (op === 'clearCal') { userType('goal-calories', ''); }
        else if (op === 'clearPro') { userType('goal-protein', ''); }
        else if (op === 'typeWeight') { userType('goal-weight', '80'); }
        else if (op === 'save') { await fn('saveGoals')(); }
      } catch (e) { errors.push(op + ': ' + e.message); }
      await settle();
      out.steps.push({ op, goal: goalEl().value, selectedIndex: goalEl().selectedIndex, calories: String(el('goal-calories').value ?? ''), protein: String(el('goal-protein').value ?? ''), weight: String(el('goal-weight').value ?? '') });
    }
    out.finalGoal = goalEl().value;
    out.calories = String(el('goal-calories').value ?? '');
    out.protein = String(el('goal-protein').value ?? '');
    out.weight = String(el('goal-weight').value ?? '');
    out.banner = String(el('portal-goal-banner').innerHTML || '');
    process.stdout.write(JSON.stringify(out));
  }
  main().catch((e) => { process.stdout.write(JSON.stringify({ fatal: e.message, errors, steps: [], saves })); });
}

/* =========================================================== the lock =========================================================== */
function suite() {
  const { execFileSync } = require('child_process');
  const C = (profile, ops, calories, protein) => ({ profile, ops, calories, protein });
  const CASES = {
    a2260: C('lose_weight', ['load', 'edit'], 2260, 162),
    a2000: C('muscle_gain', ['load', 'edit'], 2000, 150),
    saveNoEdit: C('lose_weight', ['load', 'edit', 'save'], 2260, 162),
    saveNoEdit2: C('maintain', ['load', 'edit', 'save'], 2000, 150),
    changeTypeOnly: C('lose_weight', ['load', 'edit', 'pick:general_fitness', 'save'], 2260, 162),
    noProfile: C('FAIL', ['load', 'openDirect', 'save'], 2260, 162),
    noTargets: C('lose_weight', ['load', 'edit', 'save'], null, null),
    openThenLoad: C('muscle_gain', ['openDirect', 'load'], 2260, 162),
    typeThenLateLoad: C('lose_weight', ['openDirect', 'typeCal:1800', 'load'], 2260, 162),
    clearKept: C('lose_weight', ['load', 'edit', 'clearCal', 'load'], 2260, 162),
    badZero: C('lose_weight', ['load', 'edit'], 0, 0),
    badNan: C('lose_weight', ['load', 'edit'], 'nope', 'nope'),
    weightEmpty: C('lose_weight', ['load', 'edit', 'save'], 2260, 162),
  };
  const cache = {};
  function runOnce(name) {
    const out = execFileSync(process.execPath, [__filename], {
      env: { ...process.env, EQA_GT_CHILD: '1', EQA_REPO: ROOT, EQA_GT_CASE: JSON.stringify(CASES[name]) }, encoding: 'utf8', timeout: 60000, maxBuffer: 1 << 24,
    });
    return JSON.parse(out);
  }
  const get = (name) => (cache[name] = cache[name] || [runOnce(name), runOnce(name)]);
  const both = (name, f) => { const r = get(name); f(r[0], 1); f(r[1], 2); };
  const lastSave = (d) => d.saves[d.saves.length - 1];
  const html = fs.readFileSync(path.join(ROOT, 'public/app.html'), 'utf8');
  const bannerHas = (d, cal, pro) => {
    const b = d.banner || '';
    const pretty = String(cal).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (b.includes(String(cal)) || b.includes(pretty)) && (b.includes(String(pro) + 'g') || b.includes(String(pro)));
  };

  describe('G0 harness: real app.html, real Edit button, two independent runs agree', () => {
    for (const name of Object.keys(CASES)) {
      test(`G0 ${name}: two child runs agree and the harness did not crash`, () => {
        both(name, (d) => {
          expect(d.fatal || '').toBe('');
          expect(d.errors.filter((e) => /ReferenceError|TypeError|hook|listener|inline|load saveGoals|load openModal|load loadPortalHome|load renderGoalTargets|edit:|save:/.test(e))).toEqual([]);
        });
        const r = get(name);
        expect(r[0].calories).toBe(r[1].calories);
        expect(r[0].protein).toBe(r[1].protein);
        expect(r[0].weight).toBe(r[1].weight);
        expect(JSON.stringify(r[0].saves)).toBe(JSON.stringify(r[1].saves));
      });
    }
  });

  describe('G-A opening Edit fills the saved kcal and protein, keeps the goal, leaves weight empty', () => {
    test('G-A profile 2260 / 162, lose_weight: Edit from the Home button fills both fields, goal is lose_weight, weight is empty', () => {
      both('a2260', (d) => {
        expect(d.editFound.every((x) => x === true)).toBe(true);
        expect(d.calories).toBe('2260');
        expect(d.protein).toBe('162');
        expect(d.weight).toBe('');
        expect(d.finalGoal).toBe('lose_weight');
      });
    });
    test('G-A profile 2000 / 150, muscle_gain: same rule with a second pair', () => {
      both('a2000', (d) => {
        expect(d.editFound.every((x) => x === true)).toBe(true);
        expect(d.calories).toBe('2000');
        expect(d.protein).toBe('150');
        expect(d.weight).toBe('');
        expect(d.finalGoal).toBe('muscle_gain');
      });
    });
    test('G-A opening the modal first, then loading the profile, still fills 2260 / 162', () => {
      both('openThenLoad', (d) => {
        expect(d.calories).toBe('2260');
        expect(d.protein).toBe('162');
        expect(d.weight).toBe('');
        expect(d.finalGoal).toBe('muscle_gain');
      });
    });
  });

  describe('G-B Save with no field edits posts the same numbers, no weight log, and the banner still shows them', () => {
    test('G-B 2260 / 162, twice in separate harnesses: POST /user/profile keeps the numbers and the goal; no /progress/log', () => {
      both('saveNoEdit', (d) => {
        const s = lastSave(d);
        expect(s).toBeTruthy();
        expect(s.targetCalories).toBe(2260);
        expect(s.targetProtein).toBe(162);
        expect(s.fitnessGoal).toBe('lose_weight');
        expect(d.apiCalls.filter((c) => /progress\/log/.test(c))).toEqual([]);
        expect(bannerHas(d, 2260, 162)).toBe(true);
        expect(d.toasts.some((t) => /Goals saved/.test(t))).toBe(true);
      });
    });
    test('G-B second pair 2000 / 150, maintain: same rule', () => {
      both('saveNoEdit2', (d) => {
        const s = lastSave(d);
        expect(s).toBeTruthy();
        expect(s.targetCalories).toBe(2000);
        expect(s.targetProtein).toBe(150);
        expect(s.fitnessGoal).toBe('maintain');
        expect(d.apiCalls.filter((c) => /progress\/log/.test(c))).toEqual([]);
        expect(bannerHas(d, 2000, 150)).toBe(true);
      });
    });
  });

  describe('G-C change only the goal type, leave the prefilled numbers, Save', () => {
    test('G-C posts the new goal and the same 2260 / 162', () => {
      both('changeTypeOnly', (d) => {
        const s = lastSave(d);
        expect(s.fitnessGoal).toBe('general_fitness');
        expect(s.targetCalories).toBe(2260);
        expect(s.targetProtein).toBe(162);
        expect(d.calories).toBe('2260');
        expect(d.protein).toBe('162');
      });
    });
  });

  describe('G-D no profile or no targets: fields stay blank, Save does not POST and still toasts the existing warning', () => {
    test('G-D failed profile load: fields blank, save does not POST, toast is "Enter calorie and protein targets"', () => {
      both('noProfile', (d) => {
        expect(d.calories).toBe('');
        expect(d.protein).toBe('');
        expect(d.saves).toEqual([]);
        expect(d.toasts.some((t) => t === 'warn:Enter calorie and protein targets')).toBe(true);
      });
    });
    test('G-D profile with a goal but null targets: fields blank, save does not POST, same toast', () => {
      both('noTargets', (d) => {
        expect(d.calories).toBe('');
        expect(d.protein).toBe('');
        expect(d.saves).toEqual([]);
        expect(d.toasts.some((t) => t === 'warn:Enter calorie and protein targets')).toBe(true);
      });
    });
  });

  describe('G-E and G-F a typed or cleared field is kept when the profile loads or reloads', () => {
    test('G-E customer types 1800 kcal, then a late profile load of 2260: 1800 is kept, protein still fills to 162, weight stays empty', () => {
      both('typeThenLateLoad', (d) => {
        expect(d.calories).toBe('1800');
        expect(d.protein).toBe('162');
        expect(d.weight).toBe('');
      });
    });
    test('G-F customer clears the prefilled kcal, then a profile reload: the field stays empty (not silently refilled)', () => {
      both('clearKept', (d) => {
        expect(d.calories).toBe('');
        expect(d.protein).toBe('162');
      });
    });
  });

  describe('G-G invalid or missing targets do not write NaN or 0 into the fields', () => {
    test('G-G targetCalories 0 and targetProtein 0 leave both fields blank, not 0', () => {
      both('badZero', (d) => {
        expect(d.calories).toBe('');
        expect(d.protein).toBe('');
        expect(d.weight).toBe('');
      });
    });
    test('G-G non-numeric targets leave both fields blank, not "NaN"', () => {
      both('badNan', (d) => {
        expect(d.calories).toBe('');
        expect(d.protein).toBe('');
        expect(String(d.calories).toLowerCase()).not.toBe('nan');
        expect(String(d.protein).toLowerCase()).not.toBe('nan');
      });
    });
  });

  describe('G-H the existing modal, saveGoals validation, and goal-type select are still there', () => {
    test('G-H #goal-calories, #goal-protein, #goal-weight and the saveGoals button remain in the modal', () => {
      const modal = (() => { const i = html.indexOf('id="modal-goals"'); return html.slice(i, html.indexOf('saveGoals()', i) + 40); })();
      expect(modal).toContain('id="goal-calories"');
      expect(modal).toContain('id="goal-protein"');
      expect(modal).toContain('id="goal-weight"');
      expect(modal).toMatch(/onclick="saveGoals\(\)"/);
    });
    test('G-H saveGoals still rejects blank numbers with the same toast and still does not prefill weight', () => {
      const s = (() => { const i = html.indexOf('async function saveGoals('); return html.slice(i, html.indexOf('\n}\n', i)); })();
      expect(s).toMatch(/Enter calorie and protein targets/);
      expect(s).toMatch(/goal-weight/);
    });
  });
}

if (CHILD) child();
else suite();
