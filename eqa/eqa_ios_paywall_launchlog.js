'use strict';
// EQA LOCKED (Sun 6 Dec 2026, Elite QA). FitMunch iOS paywall redesign, runtime pass-signal check (brief P3/P4/P8). Commit UNCHANGED.
// Usage: node eqa/eqa_ios_paywall_launchlog.js <app or job log> [more logs]. Read-only, no deps. Exit 1 on any FAIL.
// Each log must come from a run meant to be AU (FitMunchStoreKit scheme or storefront gate) that reached the paywall.
// Runs at scoring on the brand-shots / storefront-gate logs for iPhone 16e and iPad Air 11-inch (M3), twice.
const fs = require('fs');
const BAD = [/No packages could be found for offering/i, /Could not find products with identifiers/i, /subwise_offering/i, /shiftpay/i,
  /(^|[^.\w])com\.fitmunch\.ios\./i, /Offerings error/i, /fitmunch_weekly/i, /STOREFRONT country=(?!AUS\b)\w+/];
const SECRET = /Type '.*' into .*(auth-password|SecureTextField|password)/i; // XCTest echo of a typed credential
let fail = 0;
for (const f of process.argv.slice(2)) {
  let t = ''; try { t = fs.readFileSync(f, 'utf8'); } catch (_) { console.log(`FAIL PWL ${f} :: missing`); fail++; continue; }
  const lines = t.split('\n'); const why = [];
  lines.forEach((l, i) => { if (BAD.some((r) => r.test(l)) && !/grep|echo|Filtering the log data/.test(l)) why.push(`bad line ${i + 1}: ${l.trim().slice(0, 120)}`); if (SECRET.test(l)) why.push(`credential echo line ${i + 1}`); });
  const real = lines.filter((l) => !/grep|echo "|Filtering the log data/.test(l));
  if (!real.some((l) => /STOREFRONT country=AUS\b/.test(l))) why.push('no STOREFRONT country=AUS');
  const fetched = real.filter((l) => /plans fetched: loaded=/.test(l));
  const okFetch = fetched.some((l) => /fitmunch_monthly@[^,\s]*19\.99(\s+AUD)?/.test(l) && /fitmunch_annual@[^,\s]*149\.99(\s+AUD)?/.test(l));
  if (!okFetch) why.push(`no plans-fetched line with fitmunch_monthly 19.99 and fitmunch_annual 149.99 (${fetched.length} fetched lines)`);
  const req = [...t.matchAll(/(Requesting|Loaded) offering (\w+)/g)].map((m) => m[2]).filter((x) => x !== 'default');
  if (req.length) why.push(`offering other than default: ${[...new Set(req)].join(',')}`);
  if (why.length) fail++;
  console.log(`${why.length ? 'FAIL' : 'PASS'} PWL ${f} :: ${why.join('; ') || 'AUS, monthly 19.99, annual 149.99, default offering only, no foreign ids, no credential echo'}`);
}
if (!process.argv[2]) { console.log('FAIL PWL :: no log given'); fail++; }
console.log(`SUMMARY fail=${fail}`);
process.exitCode = fail ? 1 : 0;
