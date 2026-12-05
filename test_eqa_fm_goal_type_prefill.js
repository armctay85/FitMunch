/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA fm-workout-goal round, part 2: Edit goals modal prefill (LOCKED, owned by Elite QA, Sat 5 Dec 2026; commit UNCHANGED at the repo root,
 * do not edit, skip, loosen or delete). Companion to test_eqa_fm_workout_goal.js (unchanged).
 * Approval: ledger line 545 (Wilson, Drew's words "please run to 50% today and fix all the know issues"), Ops Lead added this to the round.
 * Promise: the Edit goals modal select #goal-type opens on the goal saved in the profile (its option values are the profile values:
 * lose_weight, muscle_gain, maintain, general_fitness, identity mapping), also when the profile loads after the modal opened; a manual pick
 * is kept; a save with no goal change sends the saved goal, so it never silently overwrites it; unknown or missing goals fall back to the
 * current first option (lose_weight), never blank; no option removed. Server: POST /api/user/profile stores fitnessGoal as sent and a save
 * that omits it leaves it alone.
 * Red on main 57e992d for one reason: nothing prefills #goal-type, so it always opens on "Lose weight" and a re-save writes lose_weight.
 *
 * Harness (this file, in a child process): runs the REAL public/app.html functions (loadPortalHome, renderGoalTargets, openModal, saveGoals
 * and any function the fix adds). "edit" taps the real Edit button that renderGoalTargets renders on Home. The select model behaves like a
 * browser <select> (invalid value becomes '', programmatic sets fire no event, a user pick fires input and change). Every case runs twice in
 * separate child processes and both runs must agree.
 * Hook contract: a function declaration in app.html, an inline onchange/oninput attribute on #goal-type, a changed Edit button onclick, or
 * a top-level statement that names goal-type or modal-goals (run once on page load).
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
  function el(id) {
    if (!els[id]) {
      const sel = /^(goal-type|wpg-goal)$/.test(id) ? selectFromHtml(id) : null;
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
    } else if (/goal-type|goal_type|goalType|modal-goals/.test(t) && !/^(?:async\s+)?function\b/.test(t)) {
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
        else if (op === 'type') { el('goal-calories').value = '2100'; el('goal-protein').value = '150'; }
        else if (op === 'save') { await fn('saveGoals')(); }
      } catch (e) { errors.push(op + ': ' + e.message); }
      await settle();
      out.steps.push({ op, goal: goalEl().value, selectedIndex: goalEl().selectedIndex });
    }
    out.finalGoal = goalEl().value;
    process.stdout.write(JSON.stringify(out));
  }
  main().catch((e) => { process.stdout.write(JSON.stringify({ fatal: e.message, errors, steps: [], saves })); });
}

/* =========================================================== the lock =========================================================== */
function suite() {
  const { execFileSync } = require('child_process');
  const FIRST = 'lose_weight';
  const VALID = ['lose_weight', 'muscle_gain', 'maintain', 'general_fitness'];
  const C = (profile, ops) => ({ profile, ops });
  const CASES = {
    lose: C('lose_weight', ['load', 'edit', 'type', 'save']),
    muscle: C('muscle_gain', ['load', 'edit', 'type', 'save']),
    maintain: C('maintain', ['load', 'edit', 'type', 'save']),
    general: C('general_fitness', ['load', 'edit', 'type', 'save']),
    openFirst: C('muscle_gain', ['openDirect', 'load', 'type', 'save']),
    reopen: C('maintain', ['load', 'edit', 'close', 'load', 'edit', 'type', 'save']),
    pickKept: C('muscle_gain', ['load', 'edit', 'pick:maintain', 'load', 'type', 'save']),
    pickFirst: C('muscle_gain', ['load', 'edit', 'pick:general_fitness', 'pick:lose_weight', 'load', 'type', 'save']),
    savedThenReopen: C('muscle_gain', ['load', 'edit', 'pick:general_fitness', 'type', 'save', 'load', 'edit', 'type', 'save']),
    noProfile: C('FAIL', ['load', 'openDirect', 'type', 'save']),
    netDown: C('THROW', ['load', 'openDirect', 'type', 'save']),
    empty: C('', ['load', 'edit', 'type', 'save']),
    nul: C(null, ['load', 'edit', 'type', 'save']),
    bogus: C('bogus', ['load', 'edit', 'type', 'save']),
    ctor: C('constructor', ['load', 'edit', 'type', 'save']),
    proto: C('__proto__', ['load', 'edit', 'type', 'save']),
    tostr: C('toString', ['load', 'edit', 'type', 'save']),
    wpgName: C('strength', ['load', 'edit', 'type', 'save']),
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
  const at = (d, op, nth) => d.steps.filter((s) => s.op === op)[nth === undefined ? 0 : nth];
  const lastSave = (d) => d.saves[d.saves.length - 1];
  const html = fs.readFileSync(path.join(ROOT, 'public/app.html'), 'utf8');
  const withEdit = Object.keys(CASES).filter((n) => CASES[n].ops.includes('edit'));

  describe('G0 harness: real app.html code, real Edit button, browser-like select, two independent runs agree', () => {
    for (const name of Object.keys(CASES)) {
      test(`G0 ${name}: no fatal error, modal select starts on its first option, both runs identical`, () => {
        const r = get(name);
        for (const d of r) {
          expect(d.fatal === undefined ? null : d.fatal).toBe(null);
          expect(d.initial).toBe(FIRST);
          expect(d.errors.filter((e) => /goal|ReferenceError|TypeError|hook|listener|inline|toplevel|load saveGoals|load openModal|load loadPortalHome|load renderGoalTargets|edit:|save:/.test(e))).toEqual([]);
          expect(d.scan.vars).toBeGreaterThan(20);
          expect(d.scan.hasActivePlanVar).toBe(true);
          if (withEdit.includes(name)) expect(d.editFound.length > 0 && d.editFound.every((x) => x === true)).toBe(true);
        }
        expect(JSON.stringify(r[0])).toBe(JSON.stringify(r[1]));
      });
    }
  });

  describe('G1 normal: the modal opens on the saved goal and a save with no goal change keeps it (run twice)', () => {
    for (const [name, goal] of [['lose', 'lose_weight'], ['muscle', 'muscle_gain'], ['maintain', 'maintain'], ['general', 'general_fitness']]) {
      test(`G1 saved ${goal}: Edit opens on ${goal}`, () => {
        both(name, (d) => { expect(at(d, 'edit').goal).toBe(goal); expect(at(d, 'edit').selectedIndex >= 0).toBe(true); });
      });
      test(`G1 saved ${goal}: Save goals with only the numbers typed sends fitnessGoal ${goal} (no silent overwrite)`, () => {
        both(name, (d) => { expect(d.saves.length).toBe(1); expect(lastSave(d).fitnessGoal).toBe(goal); });
      });
    }
    test('G1 the modal option values are exactly the profile values (identity mapping, no translation needed)', () => {
      both('lose', (d) => { expect(d.options.map((o) => o.split('|')[0])).toEqual(VALID); });
    });
    test('G1 profile loads after the modal was opened (untouched): it moves to the saved goal and a save keeps it', () => {
      both('openFirst', (d) => { expect(at(d, 'load').goal).toBe('muscle_gain'); expect(lastSave(d).fitnessGoal).toBe('muscle_gain'); });
    });
    test('G1 opening Edit a second time after a profile reload still shows the saved goal', () => {
      both('reopen', (d) => { expect(at(d, 'edit', 1).goal).toBe('maintain'); expect(lastSave(d).fitnessGoal).toBe('maintain'); });
    });
    test('G1 after saving a new goal, Edit reopens on the NEW goal and a second save keeps it', () => {
      both('savedThenReopen', (d) => {
        expect(d.saves.length).toBe(2);
        expect(d.saves[0].fitnessGoal).toBe('general_fitness');
        expect(at(d, 'edit', 1).goal).toBe('general_fitness');
        expect(d.saves[1].fitnessGoal).toBe('general_fitness');
      });
    });
  });

  describe('G2 edge: the customer manual pick is kept (run twice)', () => {
    test('G2 saved muscle_gain, customer picks Maintain, the profile reloads while the modal is open: still Maintain and Save sends maintain', () => {
      both('pickKept', (d) => { expect(at(d, 'load', 1).goal).toBe('maintain'); expect(lastSave(d).fitnessGoal).toBe('maintain'); });
    });
    test('G2 customer picks another goal then the first option (Lose weight): that pick is kept through a reload and saved', () => {
      both('pickFirst', (d) => { expect(at(d, 'load', 1).goal).toBe('lose_weight'); expect(lastSave(d).fitnessGoal).toBe('lose_weight'); });
    });
  });

  describe('G3 bad input: missing, failed or unknown saved goals fall back to the first option, never blank (run twice)', () => {
    for (const n of ['noProfile', 'netDown']) {
      test(`G3 ${n}: modal shows Lose weight, a save sends a real option, no error toast`, () => {
        both(n, (d) => {
          expect(at(d, 'openDirect').goal).toBe(FIRST);
          expect(VALID.includes(lastSave(d).fitnessGoal)).toBe(true);
          expect(d.toasts.filter((t) => t.startsWith('error:'))).toEqual([]);
        });
      });
    }
    for (const n of ['empty', 'nul', 'bogus', 'ctor', 'proto', 'tostr', 'wpgName']) {
      test(`G3 saved goal ${JSON.stringify(CASES[n].profile)}: modal falls back to Lose weight (index 0, never blank or a function string)`, () => {
        both(n, (d) => {
          expect(at(d, 'edit').goal).toBe(FIRST);
          expect(at(d, 'edit').selectedIndex).toBe(0);
          expect(VALID.includes(lastSave(d).fitnessGoal)).toBe(true);
        });
      });
    }
    test('G3 every save in every case sends one of the four real options', () => {
      for (const n of Object.keys(CASES)) both(n, (d) => { for (const s of d.saves) expect(VALID.includes(s.fitnessGoal)).toBe(true); });
    });
  });

  describe('G4 nothing removed: modal options, labels, buttons, save path', () => {
    const modal = (() => { const i = html.indexOf('id="modal-goals"'); return html.slice(i, html.indexOf('saveGoals()', i) + 40); })();
    test('G4 #goal-type keeps exactly the same four options, labels and order, and its aria-label', () => {
      both('lose', (d) => { expect(d.options).toEqual(['lose_weight|Lose weight', 'muscle_gain|💪 Build muscle', 'maintain|⚖️ Maintain weight', 'general_fitness|🏃 General fitness']); });
      expect(/<select\b[^>]*id="goal-type"[^>]*aria-label="Goal"/.test(html) || /<select\b[^>]*aria-label="Goal"[^>]*id="goal-type"/.test(html)).toBe(true);
    });
    test('G4 modal keeps its title, fields, Skip for now and Save goals buttons', () => {
      expect(modal).toContain("Let's set your goals");
      for (const id of ['goal-calories', 'goal-protein', 'goal-weight']) expect(modal).toContain('id="' + id + '"');
      expect(modal).toContain('Skip for now');
      expect(modal).toMatch(/onclick="saveGoals\(\)"/);
    });
    test('G4 saveGoals still reads #goal-type and posts fitnessGoal to /user/profile; the Home banner still has an Edit button', () => {
      const s = (() => { const i = html.indexOf('async function saveGoals('); return html.slice(i, html.indexOf('\n}\n', i)); })();
      expect(s).toMatch(/document\.getElementById\('goal-type'\)\.value/);
      expect(s).toMatch(/API\('\/user\/profile',\s*\{\s*method:\s*'POST'/);
      expect(s).toContain('fitnessGoal');
      const r = (() => { const i = html.indexOf('function renderGoalTargets('); return html.slice(i, html.indexOf('\n}\n', i)); })();
      expect(r).toMatch(/>Edit<\/button>/);
    });
    test('G4 app.html has no em dash and no cheap or budget word in markup', () => {
      expect(/\u2014/.test(html)).toBe(false);
      expect(/\b(cheap|budget)\b/i.test(html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '))).toBe(false);
    });
  });

  describe('G5 server save route: stores fitnessGoal as sent, a save that omits it leaves it alone', () => {
    const api = fs.readFileSync(path.join(ROOT, 'api_server.js'), 'utf8');
    const st = fs.readFileSync(path.join(ROOT, 'server/storage.js'), 'utf8');
    test('G5 POST /user/profile passes the body through (no default goal injected) to createOrUpdateProfile', () => {
      const i = api.indexOf("router.post('/user/profile', authMiddleware");
      expect(i >= 0).toBe(true);
      const body = api.slice(i, api.indexOf('\n});', i));
      expect(body).toMatch(/const profileData = \{ \.\.\.req\.body \};/);
      expect(/fitnessGoal\s*[:=]/.test(body)).toBe(false);
      expect(body).toMatch(/createOrUpdateProfile\(req\.user\.userId, profileData/);
    });
    function writeRow() {
      const cols = /const PROFILE_COLUMNS = \{[\s\S]*?\};/.exec(st)[0];
      const json = /const JSON_COLUMNS = new Set\([^)]*\);/.exec(st)[0];
      const i = st.indexOf('async function writeProfileRow(');
      const fnSrc = st.slice(i, st.indexOf('\n}\n', i) + 2);
      return new Function(cols + '\n' + json + '\n' + fnSrc + '\nreturn writeProfileRow;')();
    }
    async function sql(patch, row) {
      const q = [];
      await writeRow()({ query: async (text, vals) => { q.push({ text, vals }); return { rows: [] }; } }, 'u1', row, patch);
      return q[0];
    }
    test('G5 an update with fitnessGoal maintain writes fitness_goal = maintain', async () => {
      const r = await sql({ fitnessGoal: 'maintain', targetCalories: 2100, targetProtein: 150 }, { id: 9 });
      expect(r.text).toMatch(/fitness_goal = \$2/);
      expect(r.vals[1]).toBe('maintain');
    });
    test('G5 an update without fitnessGoal (or with it undefined) does not touch fitness_goal', async () => {
      const a = await sql({ targetCalories: 2100, targetProtein: 150 }, { id: 9 });
      const b = await sql({ fitnessGoal: undefined, targetCalories: 2100 }, { id: 9 });
      expect(/fitness_goal/.test(a.text)).toBe(false);
      expect(/fitness_goal/.test(b.text)).toBe(false);
    });
  });
}

if (CHILD) child(); else suite();
