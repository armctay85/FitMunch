/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA item-k STATIC locks: "no live keys, no live Stripe writes, no prod env change" (Wilson's Must, Sun 6 Dec 2026).
 * Commit unchanged; do not edit, skip, loosen or delete. Reads files only: no network, no Stripe, no keys.
 * Root defaults to the repo root (this file's folder). EQA_ITEMK_ROOT points it at a /tmp copy for the desk mutant runs.
 * Pins are from main 1e6e88d. If main changes any pinned file before launch, Elite QA re-issues this file; the builder never edits it.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ROOT = process.env.EQA_ITEMK_ROOT || __dirname;
const ok = (info, cond) => { expect(cond ? 'ok' : JSON.stringify(info)).toBe('ok'); };
const read = (rel) => (fs.existsSync(path.join(ROOT, rel)) ? fs.readFileSync(path.join(ROOT, rel), 'utf8') : null);
const sha = (rel) => (fs.existsSync(path.join(ROOT, rel)) ? crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex') : null);

const SKIP_DIRS = new Set(['node_modules', '.git', '.vercel', 'coverage', 'build', 'dist', 'DerivedData', 'Pods']);
const BINARY = /\.(png|jpe?g|gif|webp|ico|icns|pdf|zip|gz|woff2?|ttf|otf|mp4|mov|mp3|wav|jar|keystore|jks|apk|aab|ipa|a|o|so|dylib|xcassets|car|plist|pbxproj|xcuserstate|lock|svg)$/i;
function walk(dir, out) {
  for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
    if (name.isDirectory()) { if (!SKIP_DIRS.has(name.name)) walk(path.join(dir, name.name), out); continue; }
    if (!name.isFile() || BINARY.test(name.name)) continue;
    const full = path.join(dir, name.name);
    if (fs.statSync(full).size > 3 * 1024 * 1024) continue;
    out.push(full);
  }
  return out;
}
const FILES = walk(ROOT, []);
const rel = (f) => path.relative(ROOT, f);

// Key-shaped literals. A real Stripe key tail is 24+ characters. Short fakes already on main (FAKEKEYDATA99, whsec_activation) stay legal in test files.
// Outside test_*.js any key-shaped literal (8+ characters) fails unless it names itself a fake. Inside test_*.js only a real-length tail (24+) fails.
const KEY_LIVE = /\b(?:sk|rk|pk)_live_([A-Za-z0-9]{8,})/g;
const KEY_TEST = /\b(?:sk|rk|pk)_test_([A-Za-z0-9]{8,})/g;
const WHSEC = /\bwhsec_([A-Za-z0-9]{8,})/g;
const FAKE_MARK = /fake|dummy|example|placeholder|xxxx/i;
const OWN_LOCKS = /(^|\/)test_eqa_itemk_(checkout_guard|no_live_static)\.js$/;
function keyHits(re, relName, text) {
  const isTest = /(^|\/)test_[^/]*\.js$/.test(relName);
  const out = [];
  for (const m of text.matchAll(re)) {
    const tail = m[1];
    if (tail.length >= 24 || (!isTest && !FAKE_MARK.test(tail))) out.push(m[0].slice(0, 12) + '...');
  }
  return out;
}
const hitsIn = (re) => FILES.filter((f) => keyHits(re, rel(f), fs.readFileSync(f, 'utf8')).length > 0).map(rel);

describe('K1 no key-shaped literal anywhere in the tree (live, test or webhook secret): keys come from env only', () => {
  it('K1a no sk_live_ / rk_live_ / pk_live_ literal in any text file (real-length anywhere; any non-fake literal outside test files)', () => {
    const hits = hitsIn(KEY_LIVE);
    ok(hits.slice(0, 8), hits.length === 0);
  });
  it('K1b no sk_test_ / rk_test_ / pk_test_ literal in any text file (a test key is also read from env, never committed)', () => {
    const hits = hitsIn(KEY_TEST);
    ok(hits.slice(0, 8), hits.length === 0);
  });
  it('K1c no whsec_ webhook secret literal in any text file', () => {
    const hits = hitsIn(WHSEC);
    ok(hits.slice(0, 8), hits.length === 0);
  });
  it('K1d the scan really ran over the repo (guards against a wrong root making K1 vacuous)', () => {
    const names = FILES.map(rel);
    ok(names.length, names.length > 300 && names.includes('server.js') && names.includes('lib/fitmunch-checkout.js') && names.includes('jest.config.js'));
  });
});

describe('K2 checkout code paths read keys from env only and never select a live key', () => {
  const CODE = ['lib/fitmunch-checkout.js', 'server.js', 'api_server.js'];
  const LIB_STRIPE = FILES.map(rel).filter((r) => /^lib\/[^/]*(checkout|stripe|billing)[^/]*\.js$/i.test(r));
  const WATCHED = Array.from(new Set(CODE.concat(LIB_STRIPE)));
  it('K2a the watched files exist (lib/fitmunch-checkout.js, server.js, api_server.js)', () => {
    ok(WATCHED.map((w) => [w, read(w) !== null]), CODE.every((c) => read(c) !== null));
  });
  it('K2b no string literal is assigned to a Stripe key or webhook secret, and no Stripe client is built from a literal', () => {
    const bad = [];
    for (const f of WATCHED) {
      const s = read(f) || '';
      if (/(STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET|STRIPE_PUBLISHABLE_KEY)\s*(?::|=(?!=))\s*['"`]/.test(s)) bad.push([f, 'assigned literal']);
      if (/require\(\s*['"]stripe['"]\s*\)\(\s*['"`]/.test(s)) bad.push([f, 'client from literal']);
      if (/new\s+Stripe\(\s*['"`]/.test(s)) bad.push([f, 'client from literal']);
      if (/\b(?:apiKey|secretKey)\s*:\s*['"`](?:sk|rk)_/.test(s)) bad.push([f, 'apiKey literal']);
    }
    ok(bad, bad.length === 0);
  });
  it('K2c no code path names a live-specific key, secret or mode switch (STRIPE_LIVE_*, *_SECRET_KEY_LIVE, STRIPE_PROD_*, forcing livemode true, a live-prefixed key check)', () => {
    const bad = [];
    for (const f of WATCHED) {
      const s = read(f) || '';
      if (/STRIPE_(?:LIVE|PROD|PRODUCTION)_[A-Z_]+/.test(s)) bad.push([f, 'STRIPE_LIVE_*']);
      if (/STRIPE_[A-Z_]*(?:KEY|SECRET)[A-Z_]*_(?:LIVE|PROD|PRODUCTION)\b/.test(s)) bad.push([f, 'KEY_LIVE']);
      if (/livemode\s*[:=]\s*true\b/.test(s)) bad.push([f, 'forces livemode true']);
      if (/startsWith\(\s*['"`](?:sk|rk|pk)_live/.test(s)) bad.push([f, 'selects on live prefix']);
    }
    ok(bad, bad.length === 0);
  });
  it('K2d lib/fitmunch-checkout.js holds no live-key marker at all (the string _live_ appears nowhere in it)', () => {
    const s = read('lib/fitmunch-checkout.js') || '';
    ok(/_live_/.test(s), !/_live_/.test(s));
  });
  it('K2e the only Stripe secret reads in watched files are env property reads (STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET appear only as property reads such as process.env.X, env.X, source.X or env[X])', () => {
    const bad = [];
    for (const f of WATCHED) {
      const lines = (read(f) || '').split('\n');
      lines.forEach((ln, i) => {
        if (!/STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET/.test(ln)) return;
        if (/^\s*(\/\/|\*|\/\*)/.test(ln)) return;
        if (/\.STRIPE_(SECRET_KEY|WEBHOOK_SECRET)\b|\[\s*['"`]STRIPE_(SECRET_KEY|WEBHOOK_SECRET)['"`]\s*\]|console\.(log|warn)\(\s*['"`][^'"`]*(not found|missing)/i.test(ln)) return;
        bad.push([f, i + 1, ln.trim().slice(0, 90)]);
      });
    }
    ok(bad.slice(0, 6), bad.length === 0);
  });
  it('K2f no watched file prints a key, secret or token value (no console call with STRIPE_SECRET_KEY / WEBHOOK_SECRET as an argument)', () => {
    const bad = [];
    for (const f of WATCHED) {
      (read(f) || '').split('\n').forEach((ln, i) => {
        if (/console\.(log|warn|error|info|debug)\([^)]*(process\.env\.STRIPE_(SECRET_KEY|WEBHOOK_SECRET)|\bsource\.STRIPE_SECRET_KEY)/.test(ln)) bad.push([f, i + 1]);
      });
    }
    ok(bad, bad.length === 0);
  });
});

describe('K3 no production environment change: deploy and env config files are untouched', () => {
  it('K3a vercel.json has no env, build.env or runtime env block and names no STRIPE_ variable or key (the Stripe hosts in its CSP header are allowed)', () => {
    const raw = read('vercel.json');
    ok('missing', raw !== null);
    const j = JSON.parse(raw);
    const hasEnv = (o) => !!o && typeof o === 'object' && Object.keys(o).some((k) => k.toLowerCase() === 'env' || hasEnv(o[k]));
    ok('env block', !hasEnv(j));
    ok('stripe var named', !/STRIPE_[A-Z_]+|\\b(?:sk|rk|pk|whsec)_[A-Za-z0-9]{6,}/.test(raw));
  });
  it('K3b railway.json and start.sh set no Stripe variable (no export, no env block naming STRIPE_ or Stripe keys)', () => {
    const rj = read('railway.json'); const st = read('start.sh');
    ok('railway.json missing', rj !== null && st !== null);
    ok('railway', !/STRIPE_|stripe/i.test(rj) || !/"(variables|env)"/.test(rj));
    const exports = (st.match(/^\s*(export\s+)?STRIPE_[A-Z_0-9]*\s*=.*$/gm) || []).filter((l) => !/^\s*#/.test(l));
    ok(exports, exports.length === 0);
  });
  it('K3c the only .env file in the repo root is .env.example and no Stripe line in it carries a value', () => {
    const envFiles = fs.readdirSync(ROOT).filter((n) => /^\.env/.test(n));
    ok(envFiles, envFiles.length === 1 && envFiles[0] === '.env.example');
    const withValue = (read('.env.example') || '').split('\n').filter((l) => /^\s*STRIPE_[A-Z_0-9]*\s*=\s*\S/.test(l));
    ok(withValue, withValue.length === 0);
  });
  it('K3d the script that writes production env to Vercel is byte-identical to main (item k never edits it)', () => {
    ok(sha('scripts/push-env-to-vercel.mjs'), sha('scripts/push-env-to-vercel.mjs') === '2c8f370c08188940b536e89c91b1cae331545d68e1b9e9d37b957d40b55aabee');
  });
  it('K3e no GitHub workflow passes a Stripe secret to a job or writes Vercel env (no STRIPE_ secret and no `vercel env` call in .github/workflows)', () => {
    const dir = path.join(ROOT, '.github/workflows');
    const bad = [];
    for (const n of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      const s = fs.readFileSync(path.join(dir, n), 'utf8');
      if (/secrets\.STRIPE_|STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET/.test(s)) bad.push([n, 'stripe secret']);
      if (/vercel\s+env\s+(add|rm|pull)|vercel\s+--prod/.test(s)) bad.push([n, 'vercel env/prod']);
    }
    ok(bad, bad.length === 0);
  });
  it('K3f no new Stripe webhook or key config file: no file outside docs/tests/scripts names STRIPE_WEBHOOK_SECRET except server.js, api_server.js, and files that mentioned it on main', () => {
    const ALLOWED = ['server.js', '.env.example'];
    const hits = FILES.map(rel).filter((r) => !/^(docs|scripts)\//.test(r) && !/^test_|\.md$/.test(r) && /STRIPE_WEBHOOK_SECRET/.test(read(r) || ''));
    const extra = hits.filter((h) => !ALLOWED.includes(h) && !OWN_LOCKS.test(h));
    ok(extra, extra.length === 0);
  });
});

describe('K4 the runbook (when present) keeps the test-mode rules and holds no secret', () => {
  it('K4a docs/stripe-test-mode.md, if it exists, says sk_test_ is required, forbids a live key and production env edits, and holds no key-shaped literal', () => {
    const s = read('docs/stripe-test-mode.md');
    if (s === null) return;
    ok('sk_test_ rule', /sk_test_/.test(s));
    ok('forbids live key', /do not use a live secret key|never use a live (secret )?key|no live key/i.test(s));
    ok('forbids prod env', /production (vercel )?env/i.test(s) && /(do not|never|leave)[^.]*production/i.test(s));
    ok('no key literal', keyHits(KEY_LIVE, 'docs/x.md', s).length + keyHits(KEY_TEST, 'docs/x.md', s).length + keyHits(WHSEC, 'docs/x.md', s).length === 0);
  });
});
