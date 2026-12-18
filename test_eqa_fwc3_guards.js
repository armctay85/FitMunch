'use strict';
/**
 * EQA lock, FWC-3 guards. Commit UNCHANGED at the repo root. Base main 57e992d. Do not edit or delete.
 * G-*: unrelated files byte-identical, pool limits unchanged, no new em or en dashes, existing waitUntil precedents kept.
 * CI-*: once the three pools use TLS, every CI suite that points DATABASE_URL at the TLS-less CI Postgres must say DATABASE_SSL=0.
 * If main moves off 57e992d before the lock commit, EQA re-baselines the G-1 table and re-issues the sha (the brief says so).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const sha = (rel) => crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex');

// Files the brief puts out of scope or says not to bump. sha256 on 57e992d.
const PROTECTED = {
  'package.json': '8d6212f5024f1c1083d94a8973985cfb3fc618cdce63e404ecb953f6f304c76b',
  'package-lock.json': '8a5b0ee75acd68b4bc00954bf769b46dae4ad46f09676f4c42cd9fcf1a150602',
  'lib/funnel-events.js': '08dc1022da62e14b220a08be425005b8b352f0404e7d9afa21dda444319f5d7a',
  // F1 re-baselined this file: the card is fingerprinted before the subscription exists.
  // M2 re-baselined it again: the no-trial Checkout URL is returned to the customer.
  'lib/stripe-webhook.js': '26e044a5a0a156e094a83f8e99cfff02a0f2bdc1f8a2f59ddae9d0742f6c9ac9',
  // FM-09 re-baselined this file: opt-in first-provider timeoutMs on chat().
  'lib/ai-client.js': '706210bb046b22ad05e44e0baa50628918107f9207bfbdda44e7e3216917de6d',
  'lib/webhook-retry-alert.js': '3fec48ca7b7f804dc10541d3c30b610716cde11a511927a47ae61ce52aeab4af',
  'lib/session-token.js': 'bd4119260254f323005dfc434aa0a51690cdf24680f1bcf0411e8b253430225d',
};
// Pool options at the six sites (everything except connectionString and ssl). The brief forbids changing any of them.
const POOL_OPTS = {
  'api_server.js': { connectionTimeoutMillis: '5000', statement_timeout: '8000', allowExitOnIdle: 'true' },
  'lib/ai-usage.js': { connectionTimeoutMillis: '3000', statement_timeout: '2000', allowExitOnIdle: 'true' },
  'server/storage.js': { max: '20', idleTimeoutMillis: '30000', connectionTimeoutMillis: '5000', statement_timeout: '8000', allowExitOnIdle: 'true' },
  'lib/coach-store.js': { connectionTimeoutMillis: '8000', allowExitOnIdle: 'true' },
  'lib/db-migrate.js': { connectionTimeoutMillis: '3000', statement_timeout: '8000', allowExitOnIdle: 'true' },
  'server.js': { connectionTimeoutMillis: '5000' },
};
// Em dash and en dash counts already in the touched source files on 57e992d. The count may not grow.
const DASH_BASE = {
  'api_server.js': 33, 'lib/ai-usage.js': 1, 'lib/coach-store.js': 0, 'lib/db-migrate.js': 1,
  'server.js': 7, 'server/storage.js': 2, 'lib/activation-events.js': 0, 'lib/vision-diag.js': 0,
};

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
function poolOpts(rel) {
  const src = read(rel);
  const m = /\bnew\s+(?:pg\.)?Pool\s*\(/.exec(src);
  if (!m) return null;
  let arg = argText(src, m.index + m[0].length);
  arg = arg.replace(/\bssl\s*:\s*(?:\{[^}]*\}|[^,\n]+)/, '');
  const out = {};
  const re = /([A-Za-z_]\w*)\s*:\s*([^,\n}]+)/g;
  let k;
  while ((k = re.exec(arg))) out[k[1]] = k[2].trim();
  delete out.connectionString;
  return out;
}

describe('G: nothing outside the brief changes', () => {
  test('G-1 vercel.json headers are the generated rules', () => {
    const { buildHeaderRules } = require('./scripts/vercel-headers');
    expect(JSON.parse(read('vercel.json')).headers).toEqual(buildHeaderRules());
  });

  for (const rel of Object.keys(PROTECTED)) {
    test(`G-1 ${rel} is byte-identical to 57e992d`, () => {
      expect(`${rel} ${sha(rel)}`).toBe(`${rel} ${PROTECTED[rel]}`);
    });
  }

  for (const rel of Object.keys(POOL_OPTS)) {
    test(`G-2 ${rel}: pool limits, timeouts and allowExitOnIdle are unchanged`, () => {
      expect(poolOpts(rel)).toEqual(POOL_OPTS[rel]);
    });
  }

  for (const rel of Object.keys(DASH_BASE)) {
    test(`G-3 ${rel}: no new em or en dash`, () => {
      const t = read(rel);
      const n = (t.match(/\u2014/g) || []).length + (t.match(/\u2013/g) || []).length;
      expect(n).toBeLessThan(DASH_BASE[rel] + 1);
    });
  }

  test('G-4 the lock files, and the new helper once it exists, carry no em or en dash', () => {
    for (const rel of ['lib/pg-ssl.js', 'test_eqa_fwc3_pg_ssl.js', 'test_eqa_fwc3_waituntil.js', 'test_eqa_fwc3_guards.js']) {
      if (!fs.existsSync(path.join(ROOT, rel))) continue; // a missing helper is S-4's job
      expect(/[\u2013\u2014]/.test(read(rel))).toBe(false);
    }
  });

  test('G-5 the existing waitUntil precedents are kept as they are', () => {
    expect(read('api_server.js')).toContain("require('@vercel/functions').waitUntil(safe)");
    expect(read('server.js')).toMatch(/const \{ waitUntil \} = require\('@vercel\/functions'\);\s*\n\s*waitUntil\(safe\);/);
    expect(read('lib/ai-client.js')).toContain("require('@vercel/functions').waitUntil(done)");
    expect(read('lib/webhook-retry-alert.js')).toContain('waitUntil(promise)');
  });

  test('G-6 the receipt-scan and activation entry points the brief keeps are still exported', () => {
    const a = read('lib/activation-events.js');
    for (const n of ['scheduleActivationEvent', 'noteAuthenticatedRequest', 'whenActivationIdle', 'setActivationQueryForTests']) expect(a).toContain(n + ',');
    const v = read('lib/vision-diag.js');
    for (const n of ['record', 'flush', 'mergedSummary', '_setQueryForTests']) expect(v).toContain('  ' + n + ',');
    const u = read('lib/ai-usage.js');
    for (const n of ['getUsed', 'checkAndConsume', 'increment', 'recordTokens']) expect(u).toContain('  ' + n + ',');
  });
});

describe('CI: TLS on the app pools must not break the TLS-less CI Postgres', () => {
  const setupSrc = read('jest.setup.js');
  const wf = ['.github/workflows/jest.yml', '.github/workflows/web-quality.yml'].map((r) => read(r));
  const workflowsSet = wf.every((t) => /DATABASE_SSL\s*:\s*['"]?0/.test(t));
  const setupSets = /DATABASE_SSL/.test(setupSrc);
  const pgTests = fs.readdirSync(ROOT).filter((n) => /^test_.*_pg\.js$/.test(n) && /process\.env\.DATABASE_URL\s*=/.test(read(n)));

  test('CI-0 the _pg suites that assign DATABASE_URL are found', () => {
    expect(pgTests.length).toBeGreaterThan(10);
  });
  for (const n of fs.readdirSync(ROOT).filter((x) => /^test_.*_pg\.js$/.test(x) && /process\.env\.DATABASE_URL\s*=/.test(fs.readFileSync(path.join(ROOT, x), 'utf8')))) {
    test(`CI-1 ${n} runs with DATABASE_SSL=0 (in the file, in jest.setup.js, or in both CI workflow envs)`, () => {
      const inFile = /process\.env\.DATABASE_SSL\s*=\s*['"]0['"]/.test(read(n));
      expect(`${n} ssl-off=${inFile || setupSets || workflowsSet}`).toBe(`${n} ssl-off=true`);
    });
  }

  test('CI-2 DATABASE_SSL=0 is never set for production in repo config', () => {
    const vj = read('vercel.json');
    expect(vj).not.toMatch(/DATABASE_SSL/);
    for (const rel of ['.env.example', '.env.production', '.env']) {
      if (fs.existsSync(path.join(ROOT, rel))) expect(read(rel)).not.toMatch(/^\s*DATABASE_SSL\s*=\s*0/m);
    }
  });
});
