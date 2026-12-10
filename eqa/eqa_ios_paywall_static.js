'use strict';
// EQA LOCKED (Sun 6 Dec 2026, Elite QA). FitMunch iOS paywall redesign (replaces build 12). Commit UNCHANGED.
// Static Swift-source and repo checks. No deps, read-only, no simulator, no network, no git.
// Node:  node eqa/eqa_ios_paywall_static.js [repo root]   (prints PASS/FAIL per row + SUMMARY; exit 1 on any FAIL)
// Jest:  add '**/eqa_ios_paywall_static.js' to testMatch; each row is one test.
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
// Repo root: $EQA_REPO, else argv[2] (node CLI only), else this file's folder or its parent, whichever is the FitMunch repo
// (works committed at the repo root or under eqa/).
const isRepo = (d) => { try { return fs.existsSync(path.join(d, 'project.yml')) && fs.statSync(path.join(d, 'FitMunch')).isDirectory(); } catch (_) { return false; } };
const ROOT = path.resolve(process.env.EQA_REPO || (require.main === module && process.argv[2]) || [__dirname, path.resolve(__dirname, '..')].find(isRepo) || path.resolve(__dirname, '..'));
const R = (p) => path.join(ROOT, p);
const read = (p) => { try { return fs.readFileSync(R(p), 'utf8'); } catch (_) { return null; } };
const SKIP_DIR = /^(\.git|node_modules|DerivedData|build|\.build|Pods|artifacts|test-artifacts|qa-shots|attached_assets)$/;

function walk(dir, keep, out = []) {
  let ents = []; try { ents = fs.readdirSync(R(dir), { withFileTypes: true }); } catch (_) { return out; }
  for (const e of ents) {
    const p = dir ? path.join(dir, e.name) : e.name;
    if (e.isDirectory()) { if (!SKIP_DIR.test(e.name)) walk(p, keep, out); } else if (keep(p)) out.push(p);
  }
  return out;
}
// App Swift = FitMunch/** minus tests and previews.
const APP = walk('FitMunch', (p) => p.endsWith('.swift')).filter((p) => !/Tests?\/|UITests|Preview/i.test(p));
// Paywall scope: every file that renders or prices plans.
const PAYWALL = APP.filter((p) => /Paywall|Premium|Purchase|Subscription|StoreKit|Constants\.swift$/i.test(path.basename(p)));
const PAYWALL_VIEWS = APP.filter((p) => /Views\//.test(p) && /Paywall/i.test(path.basename(p)));

// Swift scanner: returns code with comments AND string bodies blanked (same length), plus the string literals.
function scan(src) {
  let code = ''; const strs = []; let i = 0; let line = 1;
  while (i < src.length) {
    const c = src[i]; const n = src[i + 1];
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') { code += ' '; i++; } continue; }
    if (c === '/' && n === '*') { let d = 0; do { if (src[i] === '/' && src[i + 1] === '*') { d++; code += '  '; i += 2; continue; } if (src[i] === '*' && src[i + 1] === '/') { d--; code += '  '; i += 2; continue; } if (src[i] === '\n') line++; code += src[i] === '\n' ? '\n' : ' '; i++; } while (i < src.length && d > 0); continue; }
    if (c === '"') {
      const triple = src.startsWith('"""', i); const q = triple ? '"""' : '"';
      let j = i + q.length; let body = ''; const startLine = line; let depth = 0;
      while (j < src.length) {
        if (src[j] === '\\' && src[j + 1] === '(') { depth++; body += '\\('; j += 2; continue; }
        if (depth > 0) { if (src[j] === '(') depth++; if (src[j] === ')') depth--; body += src[j]; j++; continue; }
        if (src[j] === '\\') { body += src[j] + (src[j + 1] || ''); j += 2; continue; }
        if (src.startsWith(q, j)) break;
        if (!triple && src[j] === '\n') break;
        if (src[j] === '\n') line++;
        body += src[j]; j++;
      }
      strs.push({ text: body, line: startLine, at: i });
      code += q + body.replace(/[^\n]/g, ' ') + q; i = j + q.length; continue;
    }
    if (c === '\n') line++;
    code += c; i++;
  }
  return { code, strs };
}
const cache = new Map();
const S = (f) => { if (!cache.has(f)) cache.set(f, scan(read(f) || '')); return cache.get(f); };
const lineOf = (src, at) => src.slice(0, at).split('\n').length;
// Context of a string literal: the source line it sits on (comments removed).
const ctxLine = (f, s) => (S(f).code.split('\n')[s.line - 1] || '');
// Function bodies: name -> code slice (balanced braces) for every `func name(`.
function funcs(f) {
  const { code } = S(f); const out = []; const re = /\bfunc\s+(\w+)\s*[(<]/g; let m;
  while ((m = re.exec(code))) {
    const open = code.indexOf('{', m.index); if (open < 0) continue; let d = 0, k = open;
    for (; k < code.length; k++) { if (code[k] === '{') d++; else if (code[k] === '}') { d--; if (!d) break; } }
    out.push({ name: m[1], body: code.slice(open, k + 1), raw: (read(f) || '').slice(open, k + 1), line: lineOf(code, m.index) });
  }
  return out;
}

const rows = [];
const row = (id, name, fn) => { let ok = false, detail = ''; try { const r = fn(); ok = !!r.ok; detail = r.detail || ''; } catch (e) { detail = 'error ' + e.message; } rows.push({ id, name, ok, detail }); };

// ---- Offering class (b12 root: PremiumManager took offerings.current, which is SubWise's prod offering in the shared RC project)
row('PW-O1', 'No app Swift reads offerings.current (any spelling, any file)', () => {
  const hits = [];
  for (const f of APP) { const { code } = S(f); const re = /[oO]fferings\s*(\(\s*\))?\s*[?!]?\s*\.\s*current\b|\.current\s*\?\?\s*\w*[oO]fferings|getOfferings[\s\S]{0,200}?\.current\b/g; let m; while ((m = re.exec(code))) hits.push(`${f}:${lineOf(code, m.index)}`); }
  return { ok: hits.length === 0, detail: hits.join(' ') || 'none' };
});
const constants = read('FitMunch/Utilities/Constants.swift') || '';
const offEnum = (constants.match(/enum\s+Offerings\s*\{([^}]*)\}/) || ['', ''])[1];
const offConsts = {}; for (const m of offEnum.matchAll(/static\s+let\s+(\w+)\s*(?::\s*String\s*)?=\s*"([^"]*)"/g)) offConsts[m[1]] = m[2];
row('PW-O2', 'Every offerings() caller selects only offering(identifier: Constants.Offerings.<k>) and every such <k> is "default" (no "main", no literal, no SubWise/ShiftPay)', () => {
  const callers = APP.filter((f) => /\.offerings\s*\(\s*\)|getOfferings\s*\(/.test(S(f).code));
  const bad = []; let selections = 0;
  for (const f of APP) {
    const raw = read(f) || ''; const re = /\.offering\s*\(\s*identifier\s*:\s*([^)]+)\)/g; let m;
    while ((m = re.exec(raw))) { selections++; const arg = m[1].trim(); const k = (arg.match(/^Constants\.Offerings\.(\w+)$/) || [])[1];
      if (!k) bad.push(`${f}:${lineOf(raw, m.index)} identifier ${arg} is not a Constants.Offerings constant`);
      else if (offConsts[k] !== 'default') bad.push(`${f}:${lineOf(raw, m.index)} Constants.Offerings.${k}="${offConsts[k]}"`); }
  }
  const sel = callers.filter((f) => !/\.offering\s*\(\s*identifier\s*:/.test(read(f) || ''));
  for (const f of sel) bad.push(`${f} calls offerings() without offering(identifier:)`);
  if (/subwise|shiftpay/i.test(offEnum)) bad.push('Constants.Offerings names a SubWise/ShiftPay offering');
  return { ok: callers.length > 0 && selections > 0 && bad.length === 0, detail: `consts ${JSON.stringify(offConsts)}; callers ${callers.join(' ') || 'none'}; ${bad.join('; ') || 'clean'}` };
});
row('PW-O3', 'Every function reading RevenueCat packages filters them through PaywallCatalog.selectSellableIds, and every product fetch requests only Constants.ProductIDs / PaywallCatalog ids (no literals)', () => {
  const bad = []; let pkgFns = 0;
  for (const f of APP) for (const fn of funcs(f)) {
    if (/availablePackages/.test(fn.body)) { pkgFns++; if (!/PaywallCatalog\.selectSellableIds\s*\(/.test(fn.body)) bad.push(`${f}:${fn.line} ${fn.name} reads availablePackages unfiltered`); }
    const re = /(Purchases\.shared\.products|Product\.products)\s*\(\s*(?:for\s*:\s*)?/g; let m;
    while ((m = re.exec(fn.raw))) { const arg = fn.raw.slice(m.index + m[0].length, m.index + m[0].length + 120);
      if (/^\s*[\[(]?\s*(Set\s*\(\s*)?\[?\s*"/.test(arg) || !/^\s*[\[(]?\s*(Set\s*\(\s*)?\[?\s*(Constants\.ProductIDs\.\w+|PaywallCatalog\.(sellable|monthly|annual))/.test(arg)) bad.push(`${f}:${fn.line} ${fn.name} fetches ${arg.split('\n')[0].trim().slice(0, 60)}`); }
  }
  return { ok: pkgFns > 0 && bad.length === 0, detail: `${pkgFns} package function(s); ${bad.join('; ') || 'clean'}` };
});
row('PW-O4', 'Sellable allow-list is exactly fitmunch_monthly + fitmunch_annual; no com.fitmunch.ios.*, SubWise, ShiftPay or fitmunch_weekly id in app Swift string literals', () => {
  const prod = (constants.match(/enum\s+ProductIDs\s*\{[\s\S]*?\n\s{4}\}/) || [''])[0];
  const ids = [...prod.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
  const hits = [];
  for (const f of APP) for (const s of S(f).strs) if (/(^|[^.\w])com\.fitmunch\.ios\.|subwise|shiftpay|fitmunch_weekly/i.test(s.text)) hits.push(`${f}:${s.line} "${s.text.slice(0, 40)}"`);
  const okIds = JSON.stringify(ids) === JSON.stringify(['fitmunch_annual', 'fitmunch_monthly']) && /sellable\s*=\s*\[\s*monthly\s*,\s*annual\s*\]/.test(prod);
  return { ok: okIds && hits.length === 0, detail: `ProductIDs ${ids.join(',')}; ${hits.join(' ') || 'no foreign ids'}` };
});

// ---- Prices (StoreKit / RevenueCat localized prices only)
const KNOWN = /\b(19\.99|149\.99|12\.99|99\.99|4\.99|9\.99|14\.99|29\.99|1\.92|2\.88|2\.87)\b/;
row('PW-P1', 'No hard-coded price in app Swift string literals (known store prices anywhere; any d.dd amount in paywall-scope files)', () => {
  const hits = [];
  for (const f of APP) for (const s of S(f).strs) { const t = s.text.replace(/\\\([^)]*\)/g, '');
    if (KNOWN.test(t) || (PAYWALL.includes(f) && /\d+[.,]\d{2}\b/.test(t))) hits.push(`${f}:${s.line} "${s.text.slice(0, 50)}"`); }
  for (const f of PAYWALL) { const { code } = S(f); const re = /(price|amount|displayPrice|priceString)\w*\s*[:=]\s*(Decimal\s*\(\s*)?\d+\.\d{2}\b/gi; let m; while ((m = re.exec(code))) hits.push(`${f}:${lineOf(code, m.index)} numeric price literal`); }
  return { ok: hits.length === 0, detail: hits.join(' ') || 'none' };
});
row('PW-P2', 'No currency symbol or ISO currency literal in paywall view string literals (A$, US$, $, €, £, ¥, AUD, USD); RevenueCat "$rc_" package ids exempt', () => {
  const hits = [];
  for (const f of PAYWALL_VIEWS) for (const s of S(f).strs) { const t = s.text.replace(/\$rc_\w+/g, '').replace(/\\\([^)]*\)/g, '');
    if (/A\$|US\$|\$|€|£|¥|\bAUD\b|\bUSD\b|\bNZD\b|\bGBP\b|\bEUR\b/.test(t) && !/==\s*$/.test(ctxLine(f, s).slice(0, ctxLine(f, s).indexOf('"')).trimEnd() + ' ')) hits.push(`${f}:${s.line} "${s.text.slice(0, 50)}"`); }
  return { ok: PAYWALL_VIEWS.length > 0 && hits.length === 0, detail: `${PAYWALL_VIEWS.join(' ')}; ${hits.join(' ') || 'none'}` };
});

// ---- Legal: Terms (FitMunch /terms is the iOS ToU), Privacy, Apple auto-renew disclosure
const PV = 'FitMunch/Views/PaywallView.swift'; const pv = read(PV) || '';
row('PW-L1', 'PaywallView opens FitMunch /terms (iOS Terms of Use) and /privacy from controls paywall-terms and paywall-privacy, labelled Terms of Use and Privacy Policy', () => {
  const strs = S(PV).strs.map((s) => s.text);
  const terms = strs.some((t) => /^https:\/\/(www\.)?fitmunch\.com\.au\/terms\/?$/.test(t)) || /Constants\.\w+\.terms\w*/i.test(pv);
  const priv = strs.some((t) => /^https:\/\/(www\.)?fitmunch\.com\.au\/privacy\/?$/.test(t)) || /Constants\.\w+\.privacy\w*/i.test(pv);
  const ids = strs.includes('paywall-terms') && strs.includes('paywall-privacy');
  const labels = strs.some((t) => /^Terms of Use$/.test(t)) && strs.some((t) => /^Privacy Policy$/.test(t));
  return { ok: terms && priv && ids && labels, detail: `terms=${terms} privacy=${priv} ids=${ids} labels=${labels}` };
});
row('PW-L2', 'Apple auto-renew disclosure (auto-renews, cancel 24 hours before period end, charged to Apple ID) exists and PaywallView renders it as paywall-renewal', () => {
  const all = PAYWALL.flatMap((f) => S(f).strs.map((s) => s.text));
  const sentence = all.find((t) => /auto-renew/i.test(t) && /24 hours/i.test(t) && /cancel/i.test(t) && /Apple ID/i.test(t));
  const rendered = /appStoreBillingSentence|renewalTerms\s*\(/.test(S(PV).code) || (sentence && pv.includes(sentence));
  const id = S(PV).strs.some((s) => s.text === 'paywall-renewal');
  return { ok: !!sentence && rendered && id, detail: `sentence=${!!sentence} rendered=${!!rendered} id=${id}` };
});
row('PW-R1', 'Restore Purchases stays (paywall-restore and paywall-restore-inline) and calls PremiumManager.restorePurchases(); Retry stays (paywall-retry)', () => {
  const ids = S(PV).strs.map((s) => s.text);
  const need = ['Restore Purchases', 'paywall-restore', 'paywall-restore-inline', 'paywall-retry'];
  const miss = need.filter((x) => !ids.includes(x));
  const calls = /\.restorePurchases\s*\(\s*\)/.test(S(PV).code);
  const pm = /func\s+restorePurchases\s*\(/.test(S('FitMunch/Utilities/PremiumManager.swift').code);
  return { ok: miss.length === 0 && calls && pm, detail: `missing ${miss.join(',') || 'none'}; calls=${calls}; PremiumManager.restorePurchases=${pm}` };
});
row('PW-G1', 'No Weekly product, card or label in paywall code', () => {
  const hits = PAYWALL.filter((f) => /fitmunch_weekly|\.weekly\b|"Weekly( Premium)?"/i.test(read(f) || ''));
  return { ok: hits.length === 0, detail: hits.join(' ') || 'none' };
});
row('PW-H1', 'Headline "Eat to your goals with every shop" (paywall-headline) is kept and can wrap: no lineLimit(1), truncationMode or fixed height in its chain', () => {
  const i = pv.indexOf('Text("Eat to your goals with every shop")'); if (i < 0) return { ok: false, detail: 'headline text missing' };
  const end = pv.indexOf('accessibilityIdentifier("paywall-headline")', i); if (end < 0 || end - i > 600) return { ok: false, detail: 'paywall-headline id not on the headline chain' };
  const chain = pv.slice(i, end);
  const bad = /\.lineLimit\s*\(\s*1\s*\)|\.truncationMode|\.frame\s*\([^)]*\bheight\s*:/.test(chain);
  return { ok: !bad, detail: bad ? chain.replace(/\s+/g, ' ').slice(0, 200) : 'wraps' };
});

// ---- Pass-signal plumbing (brief P4/P8, scope 3): AU fail-fast before captures, iPhone 16e + iPad Air 11 (M3), no secret echo
const WF = walk('.github/workflows', (p) => /\.ya?ml$/.test(p));
row('PW-S1', 'A brand-shots workflow captures on "iPhone 16e" and "iPad Air 11-inch (M3)" and runs the AU storefront gate (StorefrontGateUITests / run-storefront-gate.sh) before BrandScreenCaptureUITests', () => {
  const wf = WF.find((f) => /brand/i.test(f)); if (!wf) return { ok: false, detail: 'no brand-shots workflow' };
  const t = read(wf); const g = Math.max(t.indexOf('run-storefront-gate.sh'), t.indexOf('StorefrontGateUITests')); const c = t.indexOf('BrandScreenCaptureUITests');
  const ui = read('FitMunchUITests/BrandScreenCaptureUITests.swift'); const gate = read('FitMunchUITests/StorefrontGateUITests.swift') || '';
  const ok = /iPhone 16e/.test(t) && /iPad Air 11-inch \(M3\)/.test(t) && g >= 0 && c > g && !!ui && /149\.99/.test(gate) && /19\.99/.test(gate) && /AUS/.test(gate);
  return { ok, detail: `${wf} gate@${g} capture@${c} ui=${!!ui}` };
});
row('PW-K1', 'No UI test types a credential variable with typeText (XCTest logs typed text; QA password prefix leaked on 30 Nov)', () => {
  const hits = [];
  for (const f of walk('FitMunchUITests', (p) => p.endsWith('.swift'))) { const { code } = scan(read(f) || ''); const raw = read(f) || ''; const re = /\.typeText\s*\(\s*([^)]*)\)/g; let m;
    while ((m = re.exec(code))) { const arg = raw.slice(m.index, m.index + m[0].length); const codeArg = m[1]; // string bodies blanked: a literal like "not-the-password" is not a credential
      if (/pass(word)?|pwd|secret|token|credential/i.test(codeArg) || /qaCredential\s*\(|QA_PASSWORD|environment\s*\[/.test(arg)) hits.push(`${f}:${lineOf(code, m.index)} ${arg}`); } }
  return { ok: hits.length === 0, detail: hits.join(' ') || 'none' };
});

// ---- No App Store Connect / TestFlight / RevenueCat-write tooling added or changed
const ASC_SNAPSHOT = { // every repo file with ASC/upload/RC-API markers on main 1e6e88d, sha256
  '.github/workflows/ios-archive.yml': '65f8e60c256e5a8932939a936a75e85cbff913466e25639784978e1175e4f4e0',
  'FINAL-DELIVERY.md': 'c78b3fbb226fd8018c0d6d4fd0ed555f0bd67903ee9c51fe98be5f99afe10104',
  'IOS_FACTORY.md': '645e8b76eee2750387e4e914d5c0319f3b8e82b72c35fac39814f4673619aba5',
  'android/.gitignore': '065e4a92a240fe11a0ea230491ad9dabef143f5fd5a3e6884ad6f0395666a971',
  'asc-setup.js': '77e814e8a5a94c666727ef676d843912eaf5c978c2e81a965241087439576aed',
  'asc-update-metadata.js': '44e44ef87c6e3c16e29e89d5cc7e761041bef24c92eff25955c371b18b3f13a1',
  'asc-update.js': 'd012cf384072ac59de1161e087cf50af927c144e80aae5e91869306133a71298',
  'monetisation-checklist.md': '30024b7a77fe63111f0a3593b038619e17a57d2b515998db4bb0be98152ab660',
  'scripts/asc-fix-screenshots-and-promo.mjs': '67b8dd27943bec52bcbd355f239012caca494439a0ffbebb2e74278b153060f7',
  'scripts/asc-resubmit-with-iap.mjs': 'fa530b12f1897bb3651ef049465960fa1865dea454adba0d346d1fdbfc2a8f12',
  'scripts/asc-update-review-notes.mjs': '724095813920f97070eeff5ab9e1110a38af50dfaf477b0ad1913dd37e8267eb',
  'scripts/fix-asc-iap-metadata.mjs': '1a28063877468ed920b6f6b11d12a1cccca92493eed008335688eca052f3b6a5',
  'test_ios_store_art.js': 'c9cf8f9bb3eb2927ac86410d1da8e6e434ee18e6c179d5652322dd0da7b2e591',
};
const ASC_MARK = /api\.appstoreconnect\.apple\.com|appstoreconnect|altool|upload-testflight|upload_to_testflight|fastlane|iTMSTransporter|exportArchive|api\.revenuecat\.com|Fastfile|xcrun\s+notarytool|asc\s+(builds|apps)\s/i;
row('PW-A1', 'No App Store Connect, TestFlight, archive-export, fastlane or RevenueCat-API file added or changed (snapshot of main 1e6e88d); no ASC/RC credentials referenced in new workflows', () => {
  const self = path.relative(ROOT, __filename);
  const files = walk('', (p) => !/\.(png|jpe?g|gif|webp|mp4|mov|zip|xcframework|ipa|pdf|xlsx|ttf|otf|car|a|o)$/i.test(p) && !/(^|\/)eqa\//.test(p) && p !== self && !/^(eqa_ios_paywall_\w+\.js|eqa_ios_b12_paywall_ids\.js|README-lock\.md|SHA256SUMS)$/.test(path.basename(p)));
  const bad = [];
  for (const f of files) { let t; try { const st = fs.statSync(R(f)); if (st.size > 3e6) continue; t = fs.readFileSync(R(f), 'utf8'); } catch (_) { continue; }
    const marked = ASC_MARK.test(t) || /(^|\/)(fastlane\/|Fastfile|Appfile|Deliverfile)/.test(f);
    if (!marked) continue; const want = ASC_SNAPSHOT[f]; const got = crypto.createHash('sha256').update(fs.readFileSync(R(f))).digest('hex');
    if (!want) bad.push(`new ${f}`); else if (want !== got) bad.push(`changed ${f}`); }
  for (const f of WF.filter((x) => !ASC_SNAPSHOT[x])) if (/secrets\.(APP_?STORE\w*|ASC_\w+|REVENUECAT_(SECRET|V2|REST)\w*|RC_(SECRET|V2)\w*|MATCH_\w+|FASTLANE\w*)|-exportArchive|xcodebuild\s+[^\n]*\barchive\b/i.test(read(f) || '')) bad.push(`workflow ${f} references ASC/RC secrets or archive`);
  return { ok: bad.length === 0, detail: bad.join(' ') || `${Object.keys(ASC_SNAPSHOT).length} snapshot files unchanged` };
});

// ---- Copy auto-fails in paywall UI strings
row('PW-C1', 'No auto-fail copy in paywall-scope string literals (Pty Ltd, inc. GST, em dash, Grok, Google, Gemini, cheap, budget)', () => {
  const hits = [];
  for (const f of PAYWALL) for (const s of S(f).strs) if (/Pty\.? Ltd|inc\.? GST|\u2014|\bGrok\b|\bGoogle\b|\bGemini\b|\bcheap\b|\bbudget\b/i.test(s.text)) hits.push(`${f}:${s.line} "${s.text.slice(0, 50)}"`);
  return { ok: hits.length === 0, detail: hits.join(' ') || 'none' };
});
row('PW-B1', 'Brand: no build-11 greens (#15803D, #167A36, #2BBF5A) in paywall-scope Swift', () => {
  const hits = PAYWALL.filter((f) => /15803D|167A36|2BBF5A/i.test(read(f) || ''));
  return { ok: hits.length === 0, detail: hits.join(' ') || 'none' };
});

if (typeof describe === 'function' && typeof it === 'function') {
  describe('EQA iOS paywall redesign static locks (6 Dec 2026)', () => { for (const r of rows) it(`${r.id} ${r.name}`, () => { if (!r.ok) throw new Error(r.detail); }); });
} else {
  let fail = 0; for (const r of rows) { if (!r.ok) fail++; console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id} ${r.name} :: ${r.detail.slice(0, 400)}`); }
  console.log(`SUMMARY pass=${rows.length - fail} fail=${fail}`);
  if (require.main === module) process.exitCode = fail ? 1 : 0;
}
module.exports = { rows };
