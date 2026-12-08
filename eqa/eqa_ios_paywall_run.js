'use strict';
// EQA runner (Sun 6 Dec 2026). Plain node, no deps: runs the static paywall lock and the b12 r3 paywall-id lock
// (a Jest file) through a minimal describe/it/expect shim. Usage: node eqa/eqa_ios_paywall_run.js [repo root]. Exit 1 on any FAIL.
const path = require('path'); const { execFileSync } = require('child_process');
const fs = require('fs');
const isRepo = (d) => { try { return fs.existsSync(path.join(d, 'project.yml')) && fs.statSync(path.join(d, 'FitMunch')).isDirectory(); } catch (_) { return false; } };
// Repo root: argv[2], else $EQA_REPO, else this file's folder or its parent (committed at repo root or under eqa/).
const root = path.resolve(process.argv[2] || process.env.EQA_REPO || [__dirname, path.resolve(__dirname, '..')].find(isRepo) || path.resolve(__dirname, '..'));
let fail = 0;
try { process.stdout.write(execFileSync(process.execPath, [path.join(__dirname, 'eqa_ios_paywall_static.js'), root], { encoding: 'utf8' })); }
catch (e) { process.stdout.write(e.stdout || String(e)); fail++; }
const tests = []; let prefix = '';
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
global.describe = (n, fn) => { prefix = n; fn(); };
global.it = global.test = (n, fn) => tests.push({ n: `${prefix} > ${n}`, fn });
global.expect = (v) => ({ toBe: (x) => { if (v !== x) throw new Error(`expected ${JSON.stringify(v)} toBe ${JSON.stringify(x)}`); },
  toEqual: (x) => { if (!eq(v, x)) throw new Error(`expected ${JSON.stringify(v).slice(0, 300)} toEqual ${JSON.stringify(x)}`); },
  toBeGreaterThan: (x) => { if (!(v > x)) throw new Error(`expected ${v} > ${x}`); } });
process.env.EQA_REPO = root;
require(path.join(__dirname, 'eqa_ios_b12_paywall_ids.js'));
let idFail = 0;
for (const t of tests) { try { t.fn(); console.log(`PASS ${t.n}`); } catch (e) { idFail++; console.log(`FAIL ${t.n} :: ${e.message.slice(0, 300)}`); } }
console.log(`SUMMARY paywall-ids pass=${tests.length - idFail} fail=${idFail}`);
if (idFail) fail++;
console.log(`OVERALL ${fail ? 'FAIL' : 'PASS'}`);
process.exitCode = fail ? 1 : 0;
