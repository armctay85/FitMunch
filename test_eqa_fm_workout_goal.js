/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA fm-workout-goal lock (LOCKED, owned by Elite QA, Sat 5 Dec 2026; commit UNCHANGED at the repo root, do not edit, skip, loosen or delete).
 * Brief: /workspace/desk/fitmunch/briefs/fm-workout-goal-brief-2026-12-05.md. Drew's yes: ledger line 544 (5 Dec 2026).
 * Promise: the AI workout form (#wpg-goal) starts from the goal the customer saved in their profile
 * (lose_weight -> lose_weight, muscle_gain -> muscle_gain, general_fitness -> general_fitness, maintain -> general_fitness,
 * unknown or empty -> unchanged), a manual pick is never overwritten, nothing is removed or relabelled.
 * Red on main 57e992d for one reason: nothing prefills #wpg-goal, so it always shows its first option "muscle_gain".
 *
 * Harness (this file, in a child process): runs the REAL public/app.html functions (nav, loadPortalHome, generateWorkoutPlan, and any
 * function the fix adds) against a select model that behaves like a browser <select> (an invalid value becomes '', programmatic sets fire
 * no event, a user pick fires change and input). Every case runs twice in two separate child processes and both runs must agree.
 * Hook contract the fix may use: a function declaration in app.html, an inline onchange/oninput attribute on #wpg-goal, or a
 * top-level statement that names wpg-goal (it is run once on page load, DOMContentLoaded callbacks in it are fired).
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.EQA_REPO || __dirname;
const CHILD = process.env.EQA_WG_CHILD === '1';

/* =========================================================== child: the harness =========================================================== */
function child() {
  const html = fs.readFileSync(path.join(ROOT, 'public/app.html'), 'utf8');
  const cs = JSON.parse(process.env.EQA_WG_CASE);
  const errors = [];
  const apiCalls = [];
  const payloads = [];
  const toasts = [];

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
  function el(id) {
    if (!els[id]) {
      const sel = /^wpg-(goal|level|days|equipment|minutes)$/.test(id) ? selectFromHtml(id) : null;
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

  // top-level statements of app.html's inline scripts (declarations are lazy, wpg-goal hooks run on load)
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
    } else if (/wpg-goal|wpg_goal|wpgGoal/.test(t) && !/^(?:async\s+)?function\b/.test(t)) {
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
      if (u.startsWith('/user/profile/') && method === 'GET') {
        if (serverGoal === 'THROW') throw new Error('network down');
        if (serverGoal === 'FAIL') return { success: false };
        return { success: true, profile: { fitnessGoal: serverGoal, targetCalories: 2100, targetProtein: 150, targetCarbs: 200, targetFat: 70, dietaryPreferences: [] } };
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

  const goalEl = () => el('wpg-goal');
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

  async function main() {
    const out = { steps: [], payloads, errors, toasts, apiCalls };
    out.initial = goalEl().value;
    out.scan = { vars: Object.keys(topVars).length, hasActivePlanVar: Object.prototype.hasOwnProperty.call(topVars, 'S_activeWorkoutPlan') };
    out.options = goalEl().options.map((o) => o.value + '|' + o.text);
    // page load: top-level statements that name wpg-goal run once; DOMContentLoaded callbacks in them fire
    const cap = [];
    captureDoc = cap;
    for (const h of hooks) { try { new Function('__s', 'with (__s) { ' + h + '\n }')(scope); } catch (e) { errors.push('hook: ' + e.message); } }
    captureDoc = null;
    for (const c of cap) if (c.type === 'DOMContentLoaded' || c.type === 'load') { try { await c.fn.call(global.document, { type: c.type }); } catch (e) { errors.push('onload hook: ' + e.message); } }
    await settle();
    for (const op of cs.ops) {
      try {
        if (op === 'load') { await fn('loadPortalHome')(); }
        else if (op === 'open') { fn('nav')('workout-plans'); }
        else if (op.startsWith('nav:')) { fn('nav')(op.slice(4)); }
        else if (op.startsWith('pick:')) { userPick(op.slice(5)); }
        else if (op.startsWith('profile:')) { serverGoal = op.slice(8); }
        else if (op === 'generate') { await fn('generateWorkoutPlan')(); }
      } catch (e) { errors.push(op + ': ' + e.message); }
      await settle();
      out.steps.push({ op, goal: goalEl().value, selectedIndex: goalEl().selectedIndex });
    }
    out.finalGoal = goalEl().value;
    out.defaults = { level: el('wpg-level').value, days: el('wpg-days').value, equipment: el('wpg-equipment').value, minutes: el('wpg-minutes').value, focus: el('wpg-focus').value };
    process.stdout.write(JSON.stringify(out));
  }
  main().catch((e) => { process.stdout.write(JSON.stringify({ fatal: e.message, errors, steps: [], payloads })); });
}

/* =========================================================== the lock =========================================================== */
function suite() {
  const { execFileSync } = require('child_process');
  const FIRST = 'muscle_gain';
  const VALID = ['muscle_gain', 'lose_weight', 'strength', 'general_fitness'];
  const CASES = {
    lose: { profile: 'lose_weight', ops: ['load', 'open', 'generate'] },
    maintain: { profile: 'maintain', ops: ['load', 'open', 'generate'] },
    muscle: { profile: 'muscle_gain', ops: ['load', 'open', 'generate'] },
    general: { profile: 'general_fitness', ops: ['load', 'open', 'generate'] },
    openFirst: { profile: 'lose_weight', ops: ['open', 'load', 'generate'] },
    pickKept: { profile: 'lose_weight', ops: ['load', 'open', 'pick:strength', 'nav:portal-home', 'load', 'open', 'generate'] },
    pickBack: { profile: 'lose_weight', ops: ['load', 'open', 'pick:strength', 'pick:muscle_gain', 'load', 'open', 'generate'] },
    pickMaintain: { profile: 'maintain', ops: ['load', 'open', 'pick:lose_weight', 'load', 'open', 'generate'] },
    follow: { profile: 'lose_weight', ops: ['load', 'open', 'profile:general_fitness', 'load', 'open', 'generate'] },
    followAway: { profile: 'maintain', ops: ['load', 'open', 'nav:portal-home', 'profile:lose_weight', 'load', 'open', 'generate'] },
    noProfile: { profile: 'FAIL', ops: ['load', 'open', 'generate'] },
    netDown: { profile: 'THROW', ops: ['load', 'open', 'generate'] },
    empty: { profile: '', ops: ['load', 'open', 'generate'] },
    nul: { profile: null, ops: ['load', 'open', 'generate'] },
    bogus: { profile: 'bogus', ops: ['load', 'open', 'generate'] },
    ctor: { profile: 'constructor', ops: ['load', 'open', 'generate'] },
    proto: { profile: '__proto__', ops: ['load', 'open', 'generate'] },
    tostr: { profile: 'toString', ops: ['load', 'open', 'generate'] },
    pickOverBogus: { profile: 'bogus', ops: ['load', 'open', 'pick:lose_weight', 'load', 'open', 'generate'] },
  };
  const cache = {};
  function runOnce(name) {
    const out = execFileSync(process.execPath, [__filename], {
      env: { ...process.env, EQA_WG_CHILD: '1', EQA_REPO: ROOT, EQA_WG_CASE: JSON.stringify(CASES[name]) }, encoding: 'utf8', timeout: 60000, maxBuffer: 1 << 24,
    });
    return JSON.parse(out);
  }
  const get = (name) => (cache[name] = cache[name] || [runOnce(name), runOnce(name)]);
  const both = (name, f) => { const r = get(name); f(r[0], 1); f(r[1], 2); };
  const step = (d, i) => d.steps[i];
  const lastPayload = (d) => d.payloads[d.payloads.length - 1];
  const goalAfterOpen = (d) => { const o = d.steps.filter((s) => s.op === 'open'); return o[o.length - 1].goal; };
  const html = fs.readFileSync(path.join(ROOT, 'public/app.html'), 'utf8');

  describe('W0 harness: real app.html code runs, the select behaves like a browser select, two independent runs agree', () => {
    for (const name of Object.keys(CASES)) {
      test(`W0 ${name}: no fatal error, form starts on the first option, both runs identical`, () => {
        const r = get(name);
        for (const d of r) {
          expect(d.fatal === undefined ? null : d.fatal).toBe(null);
          expect(d.initial).toBe(FIRST);
          expect(d.errors.filter((e) => /wpg|ReferenceError|TypeError|hook|listener|inline|toplevel|load generateWorkoutPlan|load nav|load loadPortalHome/.test(e))).toEqual([]);
          expect(d.payloads.length).toBe(1);
          expect(d.scan.vars).toBeGreaterThan(20);
          expect(d.scan.hasActivePlanVar).toBe(true);
        }
        expect(JSON.stringify(r[0])).toBe(JSON.stringify(r[1]));
      });
    }
  });

  describe('W1 normal: the form opens on the goal the customer saved (run twice)', () => {
    test('W1 profile lose weight: the form opens on "Lose fat" (lose_weight)', () => {
      both('lose', (d) => { expect(goalAfterOpen(d)).toBe('lose_weight'); });
    });
    test('W1 profile lose weight: Generate sends goal lose_weight', () => {
      both('lose', (d) => { expect(lastPayload(d).goal).toBe('lose_weight'); });
    });
    test('W1 profile maintain: the form opens on General fitness (the select has no maintain option), never blank', () => {
      both('maintain', (d) => {
        expect(goalAfterOpen(d)).toBe('general_fitness');
        expect(step(d, 1).selectedIndex >= 0).toBe(true);
        expect(lastPayload(d).goal).toBe('general_fitness');
      });
    });
    test('W1 profile build muscle: the form opens on Build muscle and sends muscle_gain (control)', () => {
      both('muscle', (d) => { expect(goalAfterOpen(d)).toBe('muscle_gain'); expect(lastPayload(d).goal).toBe('muscle_gain'); });
    });
    test('W1 profile general fitness: the form opens on General fitness and sends general_fitness', () => {
      both('general', (d) => { expect(goalAfterOpen(d)).toBe('general_fitness'); expect(lastPayload(d).goal).toBe('general_fitness'); });
    });
    test('W1 the goal sent is always one of the four real options, for every profile goal', () => {
      for (const n of ['lose', 'maintain', 'muscle', 'general', 'noProfile', 'bogus', 'empty']) both(n, (d) => { expect(VALID.includes(lastPayload(d).goal)).toBe(true); });
    });
    test('W1 profile loads after the customer already opened the form: it still moves to the profile goal (untouched)', () => {
      both('openFirst', (d) => { expect(step(d, 1).goal).toBe('lose_weight'); expect(lastPayload(d).goal).toBe('lose_weight'); });
    });
    test('W1 an untouched form follows a profile goal change when the customer comes back to it', () => {
      both('follow', (d) => { expect(goalAfterOpen(d)).toBe('general_fitness'); expect(lastPayload(d).goal).toBe('general_fitness'); });
      both('followAway', (d) => { expect(goalAfterOpen(d)).toBe('lose_weight'); expect(lastPayload(d).goal).toBe('lose_weight'); });
    });
  });

  describe('W2 edge: a manual pick is never overwritten (run twice)', () => {
    test('W2 customer picks Get stronger, goes Home and back, the profile reloads: still Get stronger and Generate sends strength', () => {
      both('pickKept', (d) => {
        expect(step(d, 2).goal).toBe('strength');
        expect(step(d, 4).goal).toBe('strength');
        expect(goalAfterOpen(d)).toBe('strength');
        expect(lastPayload(d).goal).toBe('strength');
      });
    });
    test('W2 customer picks something else then goes back to the first option: that counts as a pick, it is kept', () => {
      both('pickBack', (d) => { expect(goalAfterOpen(d)).toBe('muscle_gain'); expect(lastPayload(d).goal).toBe('muscle_gain'); });
    });
    test('W2 profile maintain and the customer picks Lose fat: kept through a profile reload', () => {
      both('pickMaintain', (d) => { expect(goalAfterOpen(d)).toBe('lose_weight'); expect(lastPayload(d).goal).toBe('lose_weight'); });
    });
    test('W2 a pick made when the profile goal is unknown is kept too', () => {
      both('pickOverBogus', (d) => { expect(goalAfterOpen(d)).toBe('lose_weight'); expect(lastPayload(d).goal).toBe('lose_weight'); });
    });
  });

  describe('W3 bad input: no profile, failed profile, unknown goal values (run twice)', () => {
    test('W3 no profile (server says not ok) and profile call throws: form keeps its current default, no error, Generate works', () => {
      for (const n of ['noProfile', 'netDown']) both(n, (d) => {
        expect(goalAfterOpen(d)).toBe(FIRST);
        expect(lastPayload(d).goal).toBe(FIRST);
        expect(d.toasts.filter((t) => t.startsWith('error:'))).toEqual([]);
      });
    });
    test('W3 empty or null saved goal: form keeps its current default (never blank)', () => {
      for (const n of ['empty', 'nul']) both(n, (d) => { expect(goalAfterOpen(d)).toBe(FIRST); expect(step(d, 1).selectedIndex).toBe(0); expect(lastPayload(d).goal).toBe(FIRST); });
    });
    test('W3 unknown saved goal (bogus): form keeps its current default', () => {
      both('bogus', (d) => { expect(goalAfterOpen(d)).toBe(FIRST); expect(lastPayload(d).goal).toBe(FIRST); });
    });
    test('W3 saved goal that is an Object property name (constructor, __proto__, toString): form keeps its current default, never blank or a function string', () => {
      for (const n of ['ctor', 'proto', 'tostr']) both(n, (d) => { expect(goalAfterOpen(d)).toBe(FIRST); expect(step(d, 1).selectedIndex).toBe(0); expect(lastPayload(d).goal).toBe(FIRST); });
    });
    test('W3 no case produced an app error toast', () => {
      for (const n of Object.keys(CASES)) both(n, (d) => { expect(d.toasts.filter((t) => t.startsWith('error:'))).toEqual([]); });
    });
  });

  describe('W4 nothing else changed: no option, label or copy change, nothing removed', () => {
    test('W4 #wpg-goal keeps exactly the same four options with the same labels and order', () => {
      both('lose', (d) => {
        expect(d.options).toEqual(['muscle_gain|💪 Build muscle', 'lose_weight|Lose fat', 'strength|🏋️ Get stronger', 'general_fitness|🏃 General fitness']);
      });
    });
    test('W4 the other form fields still send their own defaults (level, days, equipment, session length, focus)', () => {
      both('lose', (d) => {
        const p = lastPayload(d);
        expect(p.level).toBe('intermediate');
        expect(p.daysPerWeek).toBe(3);
        expect(p.equipment).toBe(d.defaults.equipment);
        expect(p.sessionMinutes).toBe(parseInt(d.defaults.minutes, 10) || 60);
        expect(p.focus).toBe('');
        expect(Object.keys(p).sort()).toEqual(['daysPerWeek', 'equipment', 'focus', 'goal', 'level', 'sessionMinutes']);
      });
    });
    test('W4 workout generator markup is kept: goal select, Generate button wired to generateWorkoutPlan(), loading and output blocks', () => {
      expect(html).toContain('<label class="form-label" for="wpg-goal">My goal</label>');
      expect(html).toMatch(/id="wpg-gen-btn" onclick="generateWorkoutPlan\(\)"/);
      expect(html).toContain('id="wpg-loading"');
      expect(html).toContain('id="wpg-output"');
      expect(html).toContain('Generate my weekly program');
    });
    test('W4 Generate still reads #wpg-goal and posts to /ai/workout-plan; the server route still exists', () => {
      expect(html).toMatch(/goal:\s*document\.getElementById\('wpg-goal'\)\.value/);
      expect(html).toMatch(/API\('\/ai\/workout-plan',\s*\{\s*method:\s*'POST'/);
      expect(fs.readFileSync(path.join(ROOT, 'api_server.js'), 'utf8')).toMatch(/router\.post\('\/ai\/workout-plan',\s*authMiddleware/);
    });
    test('W4 the meal planner goal prefill (#mp-goal-sel from S.goals.fitnessGoal) and the Workout Planner nav entries are kept', () => {
      expect(html).toMatch(/gg\.value = S\.goals\.fitnessGoal/);
      expect(html).toContain('onclick="nav(\'workout-plans\')" id="nav-workout-plans"');
      expect(html).toContain('onclick="nav(\'workout-plans\')" id="nav-workout-plans-c"');
      expect(html).toMatch(/if \(id === 'workout-plans'\)[^\n]*loadWorkoutPlans\(\)/);
      expect(html).toMatch(/if \(id === 'portal-home'\)[^\n]*loadPortalHome\(\)/);
    });
    test('W4 app.html has no em dash (the base has none) and no cheap or budget word', () => {
      expect(/\u2014/.test(html)).toBe(false);
      expect(/\b(cheap|budget)\b/i.test(html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '))).toBe(false);
    });
  });

  describe('W5 server side: lose_weight gives a fat loss program, not the muscle gain one (closes the brief UNTESTED line, builder fallback)', () => {
    const wb = require(path.join(ROOT, 'lib/workout-builder.js'));
    const build = (goal) => wb.buildWorkoutPlan({ goal, level: 'intermediate', daysPerWeek: 3, equipment: 'gym', sessionMinutes: 60 });
    test('W5 lose_weight program names the goal "lose weight" and differs from muscle_gain', () => {
      const a = build('lose_weight'); const b = build('muscle_gain');
      expect(/Goal: lose weight\./.test(a.plan.summary)).toBe(true);
      expect(/Goal: muscle gain\./.test(b.plan.summary)).toBe(true);
      expect(JSON.stringify(a.plan.workouts)).not.toBe(JSON.stringify(b.plan.workouts));
    });
    test('W5 general_fitness (what maintain maps to) has its own program and names general fitness', () => {
      const g = build('general_fitness'); const m = build('muscle_gain');
      expect(/Goal: general fitness\./.test(g.plan.summary)).toBe(true);
      expect(JSON.stringify(g.plan.workouts)).not.toBe(JSON.stringify(m.plan.workouts));
    });
    test('W5 the server does not know "maintain" as a program goal, which is why the form must send general_fitness', () => {
      const x = build('maintain');
      expect(/Goal: /.test(x.plan.summary)).toBe(false);
    });
  });
}

if (CHILD) child(); else suite();
