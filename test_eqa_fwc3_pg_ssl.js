'use strict';
/**
 * EQA lock, FWC-3 part 1 (class 1: inconsistent TLS on app Pools). Commit UNCHANGED at the repo root.
 * Base main 57e992d. Do not edit or delete (sha256 in README-lock.md).
 * Case names: S-* are rule-level and structural; R-* are runtime (mocked pg, config captured, never connects).
 * G-* cases are guards a correct build already meets.
 */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const HELPER_REL = 'lib/pg-ssl.js'; // literal, so the lock cannot drift
const HELPER_ABS = path.join(ROOT, HELPER_REL);
// The six app-source constructors that exist on 57e992d. Removing one is a feature removal and fails S-1.
const SITES = ['api_server.js', 'lib/ai-usage.js', 'lib/coach-store.js', 'lib/db-migrate.js', 'server.js', 'server/storage.js'];
// On 57e992d api_server.js, lib/ai-usage.js and server/storage.js have no ssl option at all (S-2 and R-* name them).

const mockPools = [];
jest.mock('pg', () => ({
  Pool: function MockPool(cfg) {
    mockPools.push(cfg);
    this.query = async () => ({ rows: [], rowCount: 0 });
    this.on = () => {};
    this.end = async () => {};
    this.connect = async () => ({ query: async () => ({ rows: [] }), release: () => {} });
  },
}));

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const abs = path.join(dir, name);
    const st = fs.statSync(abs);
    if (st.isDirectory()) {
      if (name === 'node_modules' || name === 'scripts' || name === '.git') continue;
      walk(abs, out);
    } else if (name.endsWith('.js')) out.push(abs);
  }
  return out;
}
function appSource() {
  const files = [];
  for (const name of fs.readdirSync(ROOT)) {
    const abs = path.join(ROOT, name);
    if (!name.endsWith('.js') || !fs.statSync(abs).isFile()) continue;
    if (/^test_/.test(name) || /^eqa_/.test(name) || /^jest\./.test(name)) continue;
    files.push(abs);
  }
  for (const d of ['lib', 'server', 'api']) {
    const abs = path.join(ROOT, d);
    if (fs.existsSync(abs)) walk(abs, files);
  }
  return files.map((abs) => ({ abs, rel: path.relative(ROOT, abs).split(path.sep).join('/') }));
}
// Returns the text inside a call's parentheses with // and /* */ comments removed (string aware).
function argText(src, start) {
  let depth = 1; let q = null; let out = '';
  for (let i = start; i < src.length; i++) {
    const c = src[i]; const n = src[i + 1];
    if (q) { out += c; if (c === '\\') { out += n; i++; } else if (c === q) q = null; continue; }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i++; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; out += c; continue; }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (!depth) return out; }
    out += c;
  }
  return out;
}
function constructors(file) {
  const src = fs.readFileSync(file.abs, 'utf8');
  const found = [];
  const re = /\bnew\s+(?:pg\.)?(Pool|Client)\s*\(/g;
  let m;
  while ((m = re.exec(src))) {
    const lineStart = src.lastIndexOf('\n', m.index) + 1;
    const before = src.slice(lineStart, m.index).trim();
    if (before.startsWith('//') || before.startsWith('*') || before.startsWith('/*')) continue;
    found.push({ kind: m[1], line: src.slice(0, m.index).split('\n').length, arg: argText(src, m.index + m[0].length) });
  }
  return { src, found };
}
// Names the file binds from a require of the shared helper, or null when it requires none (or the wrong path).
function helperBindings(file, src) {
  const re = /(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*require\(\s*['"]([^'"]*pg-ssl[^'"]*)['"]\s*\)(\.[\w$]+)?/g;
  const names = [];
  let m;
  while ((m = re.exec(src))) {
    const resolved = path.resolve(path.dirname(file.abs), m[2]).replace(/\.js$/, '');
    if (resolved !== HELPER_ABS.replace(/\.js$/, '')) continue;
    if (m[1].startsWith('{')) {
      for (const part of m[1].slice(1, -1).split(',')) {
        const p = part.trim(); if (!p) continue;
        names.push(p.includes(':') ? p.split(':')[1].trim() : p);
      }
    } else names.push(m[1], ...(m[3] ? [m[1]] : []));
  }
  return names.length ? names : null;
}
function sslProblem(file, c, src) {
  const inline = /\bssl\s*:\s*require\(\s*['"]([^'"]*pg-ssl[^'"]*)['"]\s*\)\.[\w$]+\s*\(\s*\)/.exec(c.arg);
  if (inline) {
    return path.resolve(path.dirname(file.abs), inline[1]).replace(/\.js$/, '') === HELPER_ABS.replace(/\.js$/, '') ? null : `${file.rel}:${c.line} ssl requires a pg-ssl that is not ${HELPER_REL}`;
  }
  const m = /\bssl\s*:\s*([A-Za-z_$][\w$.]*)\s*\(\s*\)/.exec(c.arg);
  if (!m) return `${file.rel}:${c.line} new ${c.kind} has no ssl: helper() option`;
  const names = helperBindings(file, src);
  if (!names) return `${file.rel}:${c.line} does not require ${HELPER_REL}`;
  const root = m[1].split('.')[0];
  if (!names.includes(root)) return `${file.rel}:${c.line} ssl calls ${m[1]}() which is not bound from ${HELPER_REL}`;
  return null;
}

describe('S: every app-source Pool/Client takes ssl from one shared helper', () => {
  test('S-1 exactly the six known constructors exist (none removed, none added without the rule)', () => {
    const seen = {};
    for (const f of appSource()) {
      const { found } = constructors(f);
      if (found.length) seen[f.rel] = found.length;
    }
    expect(Object.keys(seen).sort()).toEqual(SITES.slice().sort());
    for (const k of Object.keys(seen)) expect(`${k}:${seen[k]}`).toBe(`${k}:1`);
  });

  test('S-2 every constructor passes ssl: helper() (names every file that breaks the rule)', () => {
    const bad = [];
    for (const f of appSource()) {
      const { src, found } = constructors(f);
      for (const c of found) { const p = sslProblem(f, c, src); if (p) bad.push(p); }
    }
    const files = Array.from(new Set(bad.map((b) => b.split(':')[0]))).sort();
    expect(`VIOLATING FILES: ${files.join(', ')}\n${bad.join('\n')}`).toBe('VIOLATING FILES: \n');
  });

  test('S-3 no inline rejectUnauthorized outside the helper (server.js debug probe included)', () => {
    const bad = [];
    for (const f of appSource()) {
      if (f.abs === HELPER_ABS) continue;
      fs.readFileSync(f.abs, 'utf8').split('\n').forEach((line, i) => {
        const t = line.trim();
        if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;
        if (/rejectUnauthorized/.test(line)) bad.push(`${f.rel}:${i + 1}`);
      });
    }
    expect(bad.join('\n')).toBe('');
  });

  test('S-4 the helper file exists at the locked path, is small, and does not read or print secrets', () => {
    expect(fs.existsSync(HELPER_ABS)).toBe(true);
    const src = fs.readFileSync(HELPER_ABS, 'utf8');
    expect(src.split('\n').length).toBeLessThan(40);
    expect(src).not.toMatch(/DATABASE_URL/);
    expect(src).not.toMatch(/console\./);
    expect(src).not.toMatch(/process\.env\.[A-Z_]+\s*=[^=]/);
    expect(src).toMatch(/DATABASE_SSL/);
    expect(src).toMatch(/rejectUnauthorized\s*:\s*false/);
    expect(src).not.toMatch(/rejectUnauthorized\s*:\s*true/);
  });

  test('S-5 the helper decides at call time: DATABASE_SSL=0 gives false, anything else gives the TLS object', () => {
    const mod = require(HELPER_ABS);
    const fn = typeof mod === 'function' ? mod : Object.values(mod).find((v) => typeof v === 'function');
    expect(typeof fn).toBe('function');
    const prev = process.env.DATABASE_SSL;
    try {
      delete process.env.DATABASE_SSL;
      expect(fn()).toEqual({ rejectUnauthorized: false });
      process.env.DATABASE_SSL = '0';
      expect(fn()).toBe(false);
      process.env.DATABASE_SSL = '1';
      expect(fn()).toEqual({ rejectUnauthorized: false });
      process.env.DATABASE_SSL = '';
      expect(fn()).toEqual({ rejectUnauthorized: false });
      process.env.DATABASE_SSL = 'false';
      expect(fn()).toEqual({ rejectUnauthorized: false });
      delete process.env.DATABASE_SSL;
      expect(fn()).toEqual({ rejectUnauthorized: false });
      const a = fn(); const b = fn();
      expect(a).not.toBe(b); // a fresh object each call, so one pool cannot mutate another's options
    } finally {
      if (prev === undefined) delete process.env.DATABASE_SSL; else process.env.DATABASE_SSL = prev;
    }
  });

  test('S-6 one helper only: no second ssl-deciding function in app source', () => {
    const bad = [];
    for (const f of appSource()) {
      if (f.abs === HELPER_ABS) continue;
      const t = fs.readFileSync(f.abs, 'utf8');
      if (/process\.env\.DATABASE_SSL/.test(t)) bad.push(f.rel);
    }
    expect(bad.join('\n')).toBe('');
  });
});

describe('R: the config each real module hands to pg.Pool', () => {
  const URL = 'postgres://eqa_user:eqa_pass@127.0.0.1:1/eqa_db';
  let prevUrl; let prevSsl;
  beforeEach(() => {
    prevUrl = process.env.DATABASE_URL; prevSsl = process.env.DATABASE_SSL;
    process.env.DATABASE_URL = URL;
    mockPools.length = 0;
  });
  afterEach(() => {
    if (prevUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevUrl;
    if (prevSsl === undefined) delete process.env.DATABASE_SSL; else process.env.DATABASE_SSL = prevSsl;
  });
  function clearRepoCache() {
    for (const k of Object.keys(require.cache)) if (k.startsWith(ROOT + path.sep) && !k.includes('node_modules')) delete require.cache[k];
  }
  function fresh(load) {
    if (typeof jest.isolateModules === 'function') jest.isolateModules(load);
    else { clearRepoCache(); load(); }
  }
  const SQLISH = /[?&]ssl/i;

  async function poolsFor(site) {
    mockPools.length = 0;
    let mod;
    fresh(() => { mod = require(path.join(ROOT, site)); });
    try {
      if (site === 'lib/ai-usage.js') await mod.getUsed('00000000-0000-4000-8000-0000000000aa');
      else if (site === 'lib/db-migrate.js') mod.getPool();
      else if (site === 'lib/coach-store.js') await mod.listClients('00000000-0000-4000-8000-0000000000bb');
    } catch (_) { /* the module may reject on the empty mock rows; the pool config is all we read */ }
    return mockPools.slice();
  }
  const MODES = [['unset', undefined, { rejectUnauthorized: false }], ['0', '0', false]];
  for (const site of SITES.filter((s) => s !== 'server.js')) {
    for (const [label, val, want] of MODES) {
      test(`R-${site} DATABASE_SSL=${label}: pool ssl is ${JSON.stringify(want)}`, async () => {
        if (val === undefined) delete process.env.DATABASE_SSL; else process.env.DATABASE_SSL = val;
        const pools = await poolsFor(site);
        expect(pools.length).toBeGreaterThan(0);
        for (const cfg of pools) {
          expect(cfg.connectionString).toBe(URL);
          expect(cfg.ssl).toEqual(want);
          expect(String(cfg.connectionString)).not.toMatch(SQLISH);
        }
      });
    }
  }
});
