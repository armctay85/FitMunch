'use strict';
// EQA LOCKED (Sun 6 Dec 2026, Elite QA). FitMunch iOS paywall redesign, CI-cause locks C1/C2/C3 + pass-signal integrity. Commit UNCHANGED.
// Static, no deps, read-only. Node: node eqa/eqa_ios_paywall_ci_r2.js [repo root]  (exit 1 on any FAIL).
// Root causes (from b12 runs on 57623c6, code compared with main 1e6e88d):
//  C1 b12 replaced the Me "Dark Mode" Toggle with an HStack + UIViewRepresentable switch and re-skinned the Me header (SettingsView.swift +102/-36);
//     the row now ends at 809.3 > limit 805 (AuditSupport.swift:572). Main's SettingsView passed on 24 Nov and is unchanged since.
//  C2 b12 set LaunchBackground to dark green (0F2A1F); scripts/pick-launch-frame.py accepts only a white field (white_ratio > 0.85), so every frame scored white=0.001.
//  C3 scripts/capture-b12-launch-log.sh cleanup(): `kill -INT "$LOG_PID"; wait "$LOG_PID"`. A background job in non-interactive bash ignores SIGINT, so `wait` never returns:
//     the job hung after "launch log iphone ... exit=0" until the 55 minute job timeout (01:03:09Z to 01:58:22Z), leaving `script` and `simctl` orphans.
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const isRepo = (d) => { try { return fs.existsSync(path.join(d, 'project.yml')) && fs.statSync(path.join(d, 'FitMunch')).isDirectory(); } catch (_) { return false; } };
const ROOT = path.resolve(process.env.EQA_REPO || (require.main === module && process.argv[2]) || [__dirname, path.resolve(__dirname, '..')].find(isRepo) || path.resolve(__dirname, '..'));
const R = (p) => path.join(ROOT, p);
const read = (p) => { try { return fs.readFileSync(R(p), 'utf8'); } catch (_) { return null; } };
const sha = (p) => { try { return crypto.createHash('sha256').update(fs.readFileSync(R(p))).digest('hex'); } catch (_) { return 'missing'; } };
const norm = (s) => s.replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' ').trim();
const ls = (d, re) => { try { return fs.readdirSync(R(d)).filter((f) => re.test(f)).map((f) => path.join(d, f)); } catch (_) { return []; } };
const walk = (d, re, out = []) => { let e = []; try { e = fs.readdirSync(R(d), { withFileTypes: true }); } catch (_) { return out; } for (const x of e) { const p = path.join(d, x.name); if (x.isDirectory()) { if (!/^(\.git|node_modules|DerivedData|artifacts)$/.test(x.name)) walk(p, re, out); } else if (re.test(p)) out.push(p); } return out; };
const BASE = { // main 1e6e88d
  'FitMunch/Views/SettingsView.swift': '6de24dd53e64159249d7406c5a47dec48d4517c545bae61191745919373b94ae',
  'FitMunchUITests/TabBarClearanceUITests.swift': 'a6a7dc927cb700ce68620d03e1e2404b8bfaf7b31131d6a1016417c3338868da',
  'scripts/pick-launch-frame.py': '3abce87adbe9eefbaed1847459c775a7d5053f093d49b7b7d3049d985627a48e',
  'scripts/capture-launch-frame.sh': '4f8747c218731759f45db2adea125207a17af3e3635d62341400480988964e4e',
  'scripts/round-complete.js': '86bbd82eccfbe6ec492bcae9245c5f2120bbc712b04d23a850b662f3f91fa1db',
  '.github/workflows/round-complete.yml': 'cc1a1e3e8021a9075f4dad45d18d4fcfee727d13bbc954790933cbdf50df15f8',
};
const rows = [];
const row = (id, name, fn) => { let ok = false, detail = ''; try { const r = fn(); ok = !!r.ok; detail = r.detail || ''; } catch (e) { detail = 'error ' + e.message; } rows.push({ id, name, ok, detail }); };
function fnBody(src, name) { const i = src.indexOf('func ' + name); if (i < 0) return null; const o = src.indexOf('{', i); let d = 0, k = o; for (; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}') { d--; if (!d) break; } } return src.slice(i, k + 1); }

// ---- C1: Me tab clearance
row('CI-C1a', 'Clearance assertion not loosened: AuditSupport.assertMeRestsAtFold keeps limit = fold - 8 and XCTAssertNil(cut...), and TabBarClearanceUITests.swift is byte-identical to main', () => {
  const a = read('FitMunchUITests/AuditSupport.swift') || ''; const body = fnBody(a, 'assertMeRestsAtFold') || '';
  const keeps = /let limit = fold - 8\b/.test(body) && /XCTAssertNil\(\s*cut\b/.test(body) && /straddling\.append/.test(body);
  const t = sha('FitMunchUITests/TabBarClearanceUITests.swift') === BASE['FitMunchUITests/TabBarClearanceUITests.swift'];
  return { ok: keeps && t, detail: `assertion intact=${keeps}; TabBarClearanceUITests unchanged=${t}` };
});
row('CI-C1b', 'Me tab (SettingsView.swift) is byte-identical to main 1e6e88d, and keeps the Dark Mode Toggle row me-dark-mode (the b12 HStack + UIViewRepresentable switch and Me re-skin caused the 809.3 > 805 overlap). A genuine Me change needs EQA to re-issue this lock.', () => {
  const s = read('FitMunch/Views/SettingsView.swift') || '';
  const same = sha('FitMunch/Views/SettingsView.swift') === BASE['FitMunch/Views/SettingsView.swift'];
  const toggle = /Toggle\(\s*"Dark Mode"/.test(s) && /me-dark-mode/.test(s) && !/DarkModeSwitch/.test(s);
  return { ok: same && toggle, detail: `sha unchanged=${same}; Toggle row=${toggle}` };
});
// ---- C2: launch-frame capture
row('CI-C2a', 'Launch background and launch-frame scorer agree: pick-launch-frame.py (white field, white_ratio > 0.85) and capture-launch-frame.sh unchanged from main, so LaunchBackground.colorset must be white', () => {
  const pk = read('scripts/pick-launch-frame.py') || '';
  const scorerWhite = /white_ratio\s*>\s*0\.85/.test(pk);
  const cs = read('FitMunch/Resources/Assets.xcassets/LaunchBackground.colorset/Contents.json') || '';
  const comps = [...cs.matchAll(/"(red|green|blue)"\s*:\s*"([^"]+)"/g)].map((m) => m[2].toLowerCase());
  const white = comps.length === 3 && comps.every((v) => v === '0xff' || v === '1.000' || v === '1' || v === '255');
  const unchanged = ['scripts/pick-launch-frame.py', 'scripts/capture-launch-frame.sh'].every((f) => sha(f) === BASE[f]);
  return { ok: scorerWhite && white && unchanged, detail: `scorer wants white=${scorerWhite}; colorset ${comps.join(',') || 'none'} white=${white}; scripts unchanged=${unchanged}` };
});
row('CI-C2b', 'ios-uitest.yml still runs capture-launch-frame.sh and pick-launch-frame.py, a failed pick still returns 1, and the pick call is not masked (no || true, no continue-on-error)', () => {
  const t = read('.github/workflows/ios-uitest.yml') || '';
  const calls = /capture-launch-frame\.sh/.test(t) && /if ! python3 scripts\/pick-launch-frame\.py[^\n]*; then/.test(t);
  const ret = /Launch frame was not captured for[\s\S]{0,400}?return 1/.test(t);
  const masked = /pick-launch-frame\.py[^\n]*\|\|\s*true/.test(t) || /continue-on-error/.test(t);
  return { ok: calls && ret && !masked, detail: `calls=${calls} returns1=${ret} masked=${masked}` };
});
// ---- C3: launch-log job hang
row('CI-C3a', 'A background `script -q ...` / `log stream` capture (pid var from `X=$!`) is never waited on after only SIGINT: non-interactive bash starts background jobs with SIGINT ignored, so `kill -INT "$X"; wait "$X"` never returns (the b12 iPad hang). Cleanup must `kill -TERM|-KILL` it before any wait', () => {
  const bad = [];
  for (const f of walk('scripts', /\.sh$/)) { const t = read(f) || '';
    for (const m of t.matchAll(/(?:script\s+-q|log\s+stream)[^\n]*(?:\\\n[^\n]*)*\s*&\s*\n\s*(\w+)=\$!/g)) {
      const v = m[1]; const q = '"?\\$\\{?' + v + '\\}?"?';
      const hard = new RegExp('kill\\s+-(?:TERM|KILL|9|SIGTERM|SIGKILL)\\s+' + q).test(t) || new RegExp('kill\\s+' + q + '(?![\\w-])').test(t);
      const waits = new RegExp('(^|\\n)\\s*wait\\s+' + q).test(t);
      if (waits && !hard) bad.push(`${f}: background capture ${v} is killed with INT only, then waited on`); } }
  return { ok: bad.length === 0, detail: bad.join('; ') || 'none' };
});
row('CI-C3b', 'Any workflow running capture-b12-launch-log.sh: job timeout-minutes <= 25; iPhone 16e and iPad Air 11-inch (M3) each in their own step with step timeout-minutes <= 15; no continue-on-error; no disabled job', () => {
  const wfs = ls('.github/workflows', /\.ya?ml$/).filter((f) => /capture-b12-launch-log\.sh/.test(read(f) || ''));
  if (!wfs.length) return { ok: true, detail: 'no launch-log workflow in this tree (nothing to hang)' };
  const bad = [];
  for (const f of wfs) { const t = read(f);
    const jt = [...t.matchAll(/^ {4}timeout-minutes:\s*(\d+)/gm)].map((m) => +m[1]); if (!jt.length || Math.max(...jt) > 25) bad.push(`${f} job timeout ${jt.join(',') || 'none'}`);
    const steps = t.split(/\n {6}- /).filter((s) => /capture-b12-launch-log\.sh/.test(s));
    const phone = steps.filter((s) => /iPhone 16e/.test(s) && !/iPad Air/.test(s)); const pad = steps.filter((s) => /iPad Air 11-inch \(M3\)/.test(s) && !/iPhone 16e/.test(s));
    if (!phone.length || !pad.length) bad.push(`${f} devices not in separate steps`);
    for (const s of [...phone, ...pad]) { const m = s.match(/^\s+timeout-minutes:\s*(\d+)/m); if (!m || +m[1] > 15) bad.push(`${f} step timeout ${m ? m[1] : 'none'}`); }
    if (/continue-on-error/.test(t)) bad.push(`${f} continue-on-error`); if (/^\s+if:\s*(false|\$\{\{\s*false\s*\}\})\s*$/m.test(t)) bad.push(`${f} disabled`); }
  return { ok: bad.length === 0, detail: bad.join('; ') || wfs.join(',') };
});
// ---- Pass-signal integrity: none dropped, skipped, masked or slowed
row('CI-PS1', 'Required jobs exist: brand-shots, launch-log, screenshots, uitest, design-uitest, round-complete, build-for-testing (job ids, not renamed away)', () => {
  const need = { 'brand-shots': /^ {2}brand-shots:/m, 'launch-log': /^ {2}launch-log:/m, screenshots: /^ {2}screenshots:/m, uitest: /^ {2}uitest:/m, 'design-uitest': /^ {2}design-uitest:/m, 'round-complete': /^ {2}round-complete:/m, 'build-for-testing': /^ {2}build-for-testing:/m };
  const all = ls('.github/workflows', /\.ya?ml$/).map((f) => read(f) || '').join('\n');
  const miss = Object.keys(need).filter((k) => !need[k].test(all));
  return { ok: miss.length === 0, detail: miss.length ? 'missing ' + miss.join(',') : 'all present' };
});
row('CI-PS2', 'No continue-on-error, disabled job, test skip or workflow-level timeout raise on the pass-signal workflows (vs main: XCTSkip <= 4, skip-testing <= 1, screenshots 60 / uitest 90 / design-uitest 90 / round-complete 45)', () => {
  const bad = []; const wf = ls('.github/workflows', /^(ios-.*|round-complete)\.ya?ml$/);
  for (const f of wf) { const t = read(f) || '';
    if (/continue-on-error\s*:\s*(true|\$\{\{)/.test(t)) bad.push(`${f} continue-on-error`);
    if (/^\s+if:\s*(false|\$\{\{\s*false\s*\}\}|0)\s*$/m.test(t)) bad.push(`${f} disabled`);
    if (/^\s*#\s*(-\s*)?(name|uses|run):/m.test(t) && false) bad.push(f); }
  const cap = { 'ios-screenshots.yml': 60, 'ios-design-uitest.yml': 90, 'round-complete.yml': 45 };
  for (const [f, n] of Object.entries(cap)) { const t = read('.github/workflows/' + f) || ''; const m = [...t.matchAll(/^ {4}timeout-minutes:\s*(\d+)/gm)].map((x) => +x[1]); if (!m.length || Math.max(...m) > n) bad.push(`${f} timeout ${m.join(',') || 'none'} > ${n}`); }
  const ut = read('.github/workflows/ios-uitest.yml') || ''; const um = [...ut.matchAll(/^ {4}timeout-minutes:\s*(\d+)/gm)].map((x) => +x[1]); if (!um.length || um[0] > 90) bad.push(`ios-uitest.yml uitest timeout ${um[0]}`);
  const skips = walk('FitMunchUITests', /\.swift$/).reduce((n, f) => n + ((read(f) || '').match(/XCTSkip/g) || []).length, 0); if (skips > 4) bad.push(`XCTSkip count ${skips} > 4`);
  const sk = [...walk('.github', /\.ya?ml$/), ...walk('scripts', /\.(sh|py|js)$/)].reduce((n, f) => n + ((read(f) || '').match(/-skip-testing/g) || []).length, 0); if (sk > 1) bad.push(`-skip-testing count ${sk} > 1`);
  for (const f of ['scripts/round-complete.js', '.github/workflows/round-complete.yml']) if (sha(f) !== BASE[f]) bad.push(`${f} changed`);
  return { ok: bad.length === 0, detail: bad.join('; ') || 'clean' };
});
if (typeof describe === 'function' && typeof it === 'function') {
  describe('EQA iOS paywall CI-cause locks C1/C2/C3 (6 Dec 2026)', () => { for (const r of rows) it(`${r.id} ${r.name}`, () => { if (!r.ok) throw new Error(r.detail); }); });
} else {
  let fail = 0; for (const r of rows) { if (!r.ok) fail++; console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id} ${r.name.slice(0, 110)} :: ${r.detail.slice(0, 300)}`); }
  console.log(`SUMMARY ci-r2 pass=${rows.length - fail} fail=${fail}`); if (require.main === module) process.exitCode = fail ? 1 : 0;
}
