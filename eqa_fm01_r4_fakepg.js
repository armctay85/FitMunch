'use strict';
/**
 * EQA FM-01 r4 fake Postgres (LOCKED, Elite QA, 2 Dec 2026; commit UNCHANGED at repo root, do not edit).
 * A small in-memory SQL engine so the REAL lib/ai-usage.js (the usage ledger) and any job store the builder writes both run against one shared fake
 * database, with fault injection. State lives on global.__eqaFakePg so jest.isolateModules "other instances" share one database.
 * Supported statements (keep job SQL inside these forms, or ask EQA to extend before the lock is issued):
 *   CREATE TABLE [IF NOT EXISTS], CREATE INDEX, ALTER TABLE, BEGIN/COMMIT/ROLLBACK/SET (no-ops), pg_advisory_* (granted),
 *   INSERT ... VALUES (...) [ON CONFLICT (cols) DO NOTHING | DO UPDATE SET a = expr [WHERE cond]] [RETURNING cols],
 *   UPDATE t SET a = expr [WHERE cond] [RETURNING cols], DELETE FROM t [WHERE cond],
 *   SELECT cols|*|SUM(col)|COUNT(*) FROM t [WHERE cond] [ORDER BY col [DESC]] [LIMIT n] [FOR UPDATE].
 *   Conditions: AND of  expr (=,<>,!=,<,<=,>,>=,LIKE,IS NULL,IS NOT NULL) expr.   Expressions: $n, literals, col, EXCLUDED.col, +, -,
 *   now(), interval '<n> <unit>', COALESCE(a,b), ::casts, parentheses.
 * Tables need no CREATE: an INSERT into an unknown table creates it (a migration run at deploy). Unsupported SQL on a known table throws and is recorded.
 */
function S() {
  if (!global.__eqaFakePg) global.__eqaFakePg = { tables: new Map(), faults: [], log: [], unparsed: [] };
  return global.__eqaFakePg;
}
const USAGE = 'ai_usage_monthly';
function table(name, create) {
  const st = S();
  if (!st.tables.has(name)) { if (!create) return null; st.tables.set(name, { name, pk: null, defaults: {}, rows: [] }); }
  return st.tables.get(name);
}
function tok(s) {
  const re = /\s*(\$\d+|'(?:[^']|'')*'|\d+(?:\.\d+)?|::\s*\w+|<=|>=|<>|!=|=|<|>|[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)?|[()+\-,*])/gy;
  const out = []; let m; re.lastIndex = 0;
  while (re.lastIndex < s.length && (m = re.exec(s))) out.push(m[1]);
  if (re.lastIndex < s.replace(/\s+$/, '').length) throw new Error('tokenise ' + s);
  return out;
}
function evalExpr(src, ctx) {
  const t = tok(src); let i = 0;
  const peek = () => t[i]; const next = () => t[i++];
  function cast(v, ty) {
    ty = ty.replace(/^::\s*/, '').toLowerCase();
    if (ty === 'jsonb' || ty === 'json') { if (typeof v === 'string') { try { return JSON.parse(v); } catch (_) { return v; } } return v; }
    if (ty === 'int' || ty === 'integer' || ty === 'bigint') return v == null ? v : Math.trunc(Number(v));
    return v;
  }
  function primary() {
    const x = next(); let v;
    if (x === undefined) throw new Error('eof');
    if (x === '(') { v = add(); if (next() !== ')') throw new Error('paren'); }
    else if (x[0] === '$') v = ctx.params[Number(x.slice(1)) - 1];
    else if (x[0] === "'") v = x.slice(1, -1).replace(/''/g, "'");
    else if (/^\d/.test(x)) v = Number(x);
    else if (/^true$/i.test(x)) v = true; else if (/^false$/i.test(x)) v = false; else if (/^null$/i.test(x)) v = null;
    else if (/^interval$/i.test(x)) {
      const s = next().slice(1, -1); const m = /^(\d+(?:\.\d+)?)\s*(\w+)$/.exec(s.trim()); if (!m) throw new Error('interval ' + s);
      const u = m[2].replace(/s$/, '').toLowerCase(); const mult = { second: 1e3, sec: 1e3, minute: 6e4, min: 6e4, hour: 36e5, day: 864e5 }[u]; if (!mult) throw new Error('unit ' + u);
      v = { __interval: Number(m[1]) * mult };
    } else if (/^now$/i.test(x) && peek() === '(') { next(); next(); v = new Date(Date.now()); }
    else if (/^coalesce$/i.test(x) && peek() === '(') {
      next(); const args = []; while (peek() !== ')') { args.push(add()); if (peek() === ',') next(); } next();
      v = args.find((a) => a !== null && a !== undefined); if (v === undefined) v = null;
    } else if (/^(sum|count)$/i.test(x) && peek() === '(') { // aggregate placeholder handled by SELECT; evaluate inner on row
      next(); if (peek() === '*') { next(); v = 1; } else v = add(); next();
    } else if (/^excluded\./i.test(x)) v = ctx.excluded ? ctx.excluded[x.slice(9)] : undefined;
    else if (/^[A-Za-z_]/.test(x)) { const col = x.includes('.') ? x.split('.').pop() : x; v = ctx.row ? ctx.row[col] : undefined; if (v === undefined) v = null; }
    else throw new Error('primary ' + x);
    while (peek() && /^::/.test(peek())) v = cast(v, next());
    return v;
  }
  function add() {
    let v = primary();
    while (peek() === '+' || peek() === '-') {
      const op = next(); const r = primary();
      if (v instanceof Date && r && r.__interval !== undefined) v = new Date(v.getTime() + (op === '+' ? 1 : -1) * r.__interval);
      else v = op === '+' ? Number(v) + Number(r) : Number(v) - Number(r);
    }
    return v;
  }
  const v = add(); if (i < t.length) throw new Error('trailing ' + t.slice(i).join(' '));
  return v;
}
function findTop(s, re, from = 0) {
  let depth = 0; let q = false;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (c === "'") { q = !q; continue; } if (q) continue;
    if (c === '(') depth++; else if (c === ')') depth--;
    else if (depth === 0) { const m = re.exec(s.slice(i)); if (m && m.index === 0) return i; }
  }
  return -1;
}
function splitTop(s, sep) {
  const out = []; let depth = 0; let q = false; let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") q = !q;
    if (!q) { if (c === '(') depth++; if (c === ')') depth--; if (depth === 0 && s.slice(i, i + sep.length).toLowerCase() === sep.toLowerCase() && (sep.length > 1 ? true : true)) { out.push(cur); cur = ''; i += sep.length - 1; continue; } }
    cur += c;
  }
  out.push(cur); return out;
}
function splitAnd(s) {
  const out = []; let depth = 0; let q = false; let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]; if (c === "'") q = !q;
    if (!q) { if (c === '(') depth++; if (c === ')') depth--;
      if (depth === 0 && /^\sAND\s/i.test(s.slice(i, i + 5))) { out.push(cur); cur = ''; i += 4; continue; }
      if (depth === 0 && /^\sOR\s/i.test(s.slice(i, i + 4))) throw new Error('OR unsupported'); }
    cur += c;
  }
  out.push(cur); return out.map((x) => x.trim()).filter(Boolean);
}
function cmp(a, b) { if (a instanceof Date) a = a.getTime(); if (b instanceof Date) b = b.getTime(); return a < b ? -1 : a > b ? 1 : 0; }
function cond(where, ctx) {
  if (!where) return true;
  for (const part of splitAnd(where)) {
    const p = part.replace(/^\((.*)\)$/s, '$1');
    const m = /^(.*?)\s*(\bIS NOT NULL\b|\bIS NULL\b|\bNOT LIKE\b|\bLIKE\b|<=|>=|<>|!=|=|<|>)\s*(.*)$/is.exec(p);
    if (!m) throw new Error('cond ' + p);
    const op = m[2].toUpperCase(); const l = evalExpr(m[1], ctx);
    if (op === 'IS NULL') { if (!(l === null || l === undefined)) return false; continue; }
    if (op === 'IS NOT NULL') { if (l === null || l === undefined) return false; continue; }
    const r = evalExpr(m[3], ctx);
    if (op === 'LIKE' || op === 'NOT LIKE') { const re = new RegExp('^' + String(r).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*') + '$'); if (re.test(String(l)) === (op === 'NOT LIKE')) return false; continue; }
    if (l === null || l === undefined || r === null || r === undefined) return false;
    const c = cmp(l, r);
    const ok = op === '=' ? c === 0 : (op === '<>' || op === '!=') ? c !== 0 : op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0;
    if (!ok) return false;
  }
  return true;
}
function project(list, row, ctx) {
  const out = {};
  for (const item of splitTop(list, ',')) {
    const t = item.trim(); if (t === '*') { Object.assign(out, row); continue; }
    const am = /^(.*?)\s+AS\s+(\w+)$/is.exec(t);
    const expr = am ? am[1] : t; const name = am ? am[2] : (/(\w+)$/.exec(expr.replace(/::\w+$/, '')) || [])[1];
    out[name] = evalExpr(expr, { ...ctx, row });
  }
  return out;
}
function applyAssign(assigns, row, ctx) {
  const next = {};
  for (const a of splitTop(assigns, ',')) {
    const m = /^\s*(\w+)\s*=\s*(.*)$/s.exec(a); if (!m) throw new Error('assign ' + a);
    next[m[1]] = evalExpr(m[2], { ...ctx, row });
  }
  Object.assign(row, next);
}
async function runFaults(sql) {
  for (const f of S().faults) {
    if (f.times > 0 && f.match(sql)) {
      f.times--; f.hits = (f.hits || 0) + 1;
      if (f.delayMs) await new Promise((r) => setTimeout(r, f.delayMs));
      throw new Error(f.error || 'fake pg fault');
    }
  }
}
function parse(sqlIn, params) {
  const sql = sqlIn.replace(/\s+/g, ' ').trim().replace(/;$/, '');
  let m;
  if (/^(BEGIN|COMMIT|ROLLBACK|START TRANSACTION|SET |SAVEPOINT|RELEASE|LOCK )/i.test(sql)) return { rows: [], rowCount: 0 };
  if (/pg_(try_)?advisory/i.test(sql)) return { rows: [{ locked: true, pg_try_advisory_xact_lock: true, pg_try_advisory_lock: true }], rowCount: 1 };
  if ((m = /^CREATE (?:UNIQUE )?INDEX/i.exec(sql))) return { rows: [], rowCount: 0 };
  if ((m = /^ALTER TABLE/i.exec(sql))) return { rows: [], rowCount: 0 };
  if ((m = /^CREATE TABLE (?:IF NOT EXISTS )?(\w+)\s*\((.*)\)$/is.exec(sql))) {
    const t = table(m[1], true);
    for (const col of splitTop(m[2], ',')) {
      const c = col.trim(); let pm;
      if ((pm = /^PRIMARY KEY\s*\(([^)]*)\)/i.exec(c))) { t.pk = pm[1].split(',').map((x) => x.trim()); continue; }
      if (/^(UNIQUE|CONSTRAINT|FOREIGN|CHECK)/i.test(c)) continue;
      const nm = /^(\w+)\s+/.exec(c); if (!nm) continue;
      if (/\bPRIMARY KEY\b/i.test(c)) t.pk = [nm[1]];
      const dm = /\bDEFAULT\s+(.+?)(?=\s+(?:NOT NULL|NULL|PRIMARY|UNIQUE|REFERENCES|CHECK)\b|$)/i.exec(c);
      if (dm) t.defaults[nm[1]] = dm[1];
    }
    return { rows: [], rowCount: 0 };
  }
  if ((m = /^INSERT INTO (\w+)\s*\(([^)]*)\)\s*VALUES\s*/i.exec(sql))) {
    const tname = m[1]; const cols = m[2].split(',').map((x) => x.trim());
    const rest = sql.slice(m[0].length); if (rest[0] !== '(') throw new Error('values');
    let depth = 0; let end = -1; let q = false;
    for (let i = 0; i < rest.length; i++) { const c = rest[i]; if (c === "'") q = !q; if (q) continue; if (c === '(') depth++; if (c === ')') { depth--; if (depth === 0) { end = i; break; } } }
    const vals = splitTop(rest.slice(1, end), ',').map((e) => evalExpr(e.trim(), { params }));
    let tail = rest.slice(end + 1).trim();
    const t = table(tname, true); if (!t.pk && cols.includes('id')) t.pk = ['id'];
    const row = {}; for (const [k, spec] of Object.entries(t.defaults)) row[k] = evalExpr(spec, { params: [] });
    cols.forEach((c, i) => { row[c] = vals[i]; });
    if (!('created_at' in row) || row.created_at === undefined) row.created_at = new Date(Date.now());
    let conflict = null; let action = null; let setClause = null; let whereClause = null; let ret = null;
    const ri = findTop(tail, /^RETURNING\b/i); if (ri >= 0) { ret = tail.slice(ri + 9).trim(); tail = tail.slice(0, ri).trim(); }
    let cm;
    if ((cm = /^ON CONFLICT\s*\(([^)]*)\)\s*(DO NOTHING|DO UPDATE SET\s+)(.*)$/is.exec(tail))) {
      conflict = cm[1].split(',').map((x) => x.trim());
      if (/NOTHING/i.test(cm[2])) action = 'nothing'; else {
        action = 'update'; const wi = findTop(cm[3], /^\sWHERE\s/i);
        if (wi >= 0) { setClause = cm[3].slice(0, wi); whereClause = cm[3].slice(wi + 7); } else setClause = cm[3];
      }
    } else if (tail) throw new Error('insert tail ' + tail);
    const key = conflict || t.pk;
    const existing = key ? t.rows.find((r) => key.every((k) => r[k] === row[k])) : null;
    if (existing) {
      if (action === 'nothing' || !action) { if (!action) throw new Error('duplicate key'); return { rows: [], rowCount: 0 }; }
      const ctx = { params, excluded: row };
      if (!cond(whereClause, { ...ctx, row: existing })) return { rows: [], rowCount: 0 };
      applyAssign(setClause, existing, ctx);
      return { rows: ret ? [project(ret, existing, ctx)] : [], rowCount: 1 };
    }
    t.rows.push(row);
    return { rows: ret ? [project(ret, row, { params })] : [], rowCount: 1 };
  }
  if ((m = /^UPDATE (\w+) SET (.*)$/is.exec(sql))) {
    const t = table(m[1], false); if (!t) return { rows: [], rowCount: 0 };
    let body = m[2]; let ret = null; const ri = findTop(body, /^\sRETURNING\s/i); if (ri >= 0) { ret = body.slice(ri + 11); body = body.slice(0, ri); }
    let where = null; const wi = findTop(body, /^\sWHERE\s/i); let set = body; if (wi >= 0) { set = body.slice(0, wi); where = body.slice(wi + 7); }
    const hit = t.rows.filter((r) => cond(where, { params, row: r }));
    const out = [];
    for (const r of hit) { applyAssign(set, r, { params }); if (ret) out.push(project(ret, r, { params })); }
    return { rows: out, rowCount: hit.length };
  }
  if ((m = /^DELETE FROM (\w+)(?: WHERE (.*))?$/is.exec(sql))) {
    const t = table(m[1], false); if (!t) return { rows: [], rowCount: 0 };
    const keep = []; let n = 0; for (const r of t.rows) { if (cond(m[2], { params, row: r })) n++; else keep.push(r); } t.rows = keep;
    return { rows: [], rowCount: n };
  }
  if ((m = /^SELECT (.*?) FROM (\w+)(.*)$/is.exec(sql))) {
    const t = table(m[2], false); if (!t) return { rows: [], rowCount: 0 };
    let tail = m[3].trim();
    tail = tail.replace(/\s+FOR (UPDATE|SHARE)( SKIP LOCKED| NOWAIT)?$/i, '');
    let limit = null; const lm = /\sLIMIT (\d+)$/i.exec(' ' + tail); if (lm) { limit = Number(lm[1]); tail = tail.replace(/\s*LIMIT \d+$/i, ''); }
    let order = null; const oi = findTop(' ' + tail, /^\sORDER BY\s/i); if (oi >= 0) { order = (' ' + tail).slice(oi + 10).trim(); tail = (' ' + tail).slice(0, oi).trim(); }
    let where = null; if (/^WHERE /i.test(tail)) where = tail.slice(6); else if (tail) throw new Error('select tail ' + tail);
    let rows = t.rows.filter((r) => cond(where, { params, row: r }));
    if (order) { const [col, dir] = order.split(/\s+/); rows = rows.slice().sort((a, b) => (cmp(a[col], b[col])) * (/desc/i.test(dir || '') ? -1 : 1)); }
    if (limit != null) rows = rows.slice(0, limit);
    const list = m[1];
    const sm = /SUM\(\s*(\w+)\s*\)/i.exec(list);
    if (sm) { const total = rows.reduce((n, r) => n + (Number(r[sm[1]]) || 0), 0); const al = /\sAS\s+(\w+)\s*$/i.exec(list); return { rows: [{ [al ? al[1] : 'sum']: total }], rowCount: 1 }; }
    if (/COUNT\(\s*\*\s*\)/i.test(list)) { const al = /\sAS\s+(\w+)\s*$/i.exec(list); return { rows: [{ [al ? al[1] : 'count']: rows.length }], rowCount: 1 }; }
    return { rows: rows.map((r) => project(list, r, { params })), rowCount: rows.length };
  }
  throw new Error('unsupported');
}
async function run(sql, params = []) {
  const st = S(); st.log.push(String(sql).replace(/\s+/g, ' ').slice(0, 120));
  await runFaults(String(sql));
  try { return parse(String(sql), params); } catch (e) {
    st.unparsed.push(String(sql).replace(/\s+/g, ' ').slice(0, 160) + ' :: ' + e.message);
    throw new Error('EQA fake pg cannot run this SQL: ' + e.message);
  }
}
class Pool {
  constructor() {}
  on() { return this; }
  async query(a, b, c) {
    const text = typeof a === 'string' ? a : a.text; const values = typeof a === 'string' ? (Array.isArray(b) ? b : []) : (a.values || []);
    const cb = typeof b === 'function' ? b : typeof c === 'function' ? c : null;
    if (cb) { run(text, values).then((r) => cb(null, r), (e) => cb(e)); return undefined; }
    return run(text, values);
  }
  async connect() { return { query: (a, b) => this.query(a, b), release() {}, on() {} }; }
  async end() {}
}
function jobRows() { const out = []; for (const [n, t] of S().tables) if (n !== USAGE) for (const r of t.rows) out.push({ table: n, row: r }); return out; }
module.exports = {
  Pool, pg: () => ({ Pool }),
  state: S,
  reset() { const st = S(); st.tables.clear(); st.faults.length = 0; st.log.length = 0; st.unparsed.length = 0; },
  monthKey() { return new Date().toISOString().slice(0, 7); },
  seedUsage(userId, n, feature = 'meal_plan') { const t = table(USAGE, true); t.pk = ['user_id', 'month', 'feature']; t.rows.push({ user_id: String(userId), month: new Date().toISOString().slice(0, 7), feature, count: n, updated_at: new Date(Date.now()) }); },
  ledgerUsed(userId, feature = 'meal_plan') { const t = table(USAGE, false); if (!t) return 0; return t.rows.filter((r) => r.user_id === String(userId) && r.feature === feature && /^\d{4}-\d{2}$/.test(r.month)).reduce((n, r) => n + r.count, 0); },
  fault(match, opts = {}) { const f = { match: typeof match === 'function' ? match : (s) => match.test(s), times: opts.times == null ? Infinity : opts.times, error: opts.error, delayMs: opts.delayMs || 0, hits: 0 }; S().faults.push(f); return f; },
  clearFaults() { S().faults.length = 0; },
  jobRows,
  rowsWithId(id) { return jobRows().filter((x) => x.row.id === id); },
  /** Make every row with this id look ms older (every Date column and *_at / *_ms number). Nothing else changes. */
  age(id, ms) {
    let n = 0;
    for (const { row } of jobRows()) if (row.id === id) { n++; for (const k of Object.keys(row)) { if (row[k] instanceof Date) row[k] = new Date(row[k].getTime() - ms); else if (typeof row[k] === 'number' && /(_at|_ms)$/.test(k) && row[k] > 1e11) row[k] -= ms; } }
    return n;
  },
};
