'use strict';
/**
 * Build 14 Round 0 locked tests (written before any build). Scope: I1, I3, I4, I7, S2.
 * LOCKED on branch build14/tests-first. The builder may not edit, skip or delete this file.
 * Structural (rule-level) checks read the source on disk; behaviour checks drive the real consent module.
 * Run locally: npx jest --testMatch '**\/test_build14_*.js' --runInBand --coverage=false
 * Round 1 must add this file to jest.config.js testMatch (test_jest_testmatch_guard.js requires it).
 */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const lineOf = (src, idx) => src.slice(0, idx).split('\n').length;

/** Text of a top-level route handler: from its declaration to the next line that is exactly "});". */
function blockFrom(src, startRe) {
  const m = startRe.exec(src);
  if (!m) return null;
  const rest = src.slice(m.index);
  const end = rest.indexOf('\n});');
  return { text: end < 0 ? rest : rest.slice(0, end + 4), line: lineOf(src, m.index) };
}

// Every signed-in server path that can send user data to an AI provider.
const AI_ROUTES = [
  { name: 'POST /api/ai/insight', file: 'api_server.js', start: /router\.post\('\/ai\/insight'/ },
  { name: 'POST /api/ai/chat', file: 'api_server.js', start: /router\.post\('\/ai\/chat'/ },
  { name: 'POST /api/ai/workout-plan', file: 'api_server.js', start: /router\.post\('\/ai\/workout-plan'/ },
  { name: 'GET /api/ai/weekly-review', file: 'api_server.js', start: /router\.get\('\/ai\/weekly-review'/ },
  { name: 'POST /api/meal-plan/generate', file: 'meal-planner.js', start: /router\.post\('\/generate'/ },
  { name: 'POST /api/receipt/scan', file: 'receipt-scanner.js', start: /router\.post\('\/scan'/ },
];

const VERSION_AWARE = /consentVersion|hasCurrentConsent|aiConsentScope|withAiConsent|ConsentVersion|consent_version/;

describe('I1: server-side AI consent version', () => {
  const consent = require('./lib/ai-data-consent');
  const current = () => consent.CURRENT_AI_CONSENT_VERSION ?? consent.CURRENT_CONSENT_VERSION;

  it('the consent module names a current consent version (number >= 2; the old boolean consent counts as version 1)', () => {
    expect(typeof current()).toBe('number');
    expect(current()).toBeGreaterThanOrEqual(2);
  });

  it('a legacy consent (boolean true, no version) still allows AI but is NOT current, so it is never routed to OpenRouter', () => {
    expect(typeof consent.hasCurrentConsent).toBe('function');
    expect(consent.choiceFromSettings({ aiDataConsent: true })).toBe('allow');
    expect(consent.hasCurrentConsent({ aiDataConsent: true })).toBe(false);
    expect(consent.hasCurrentConsent({ aiDataConsent: true, aiDataConsentVersion: 1 })).toBe(false);
  });

  it('a consent saved at the current version is current; denied or unanswered never is', () => {
    expect(typeof consent.hasCurrentConsent).toBe('function');
    const v = current();
    expect(consent.hasCurrentConsent({ aiDataConsent: true, aiDataConsentVersion: v })).toBe(true);
    expect(consent.hasCurrentConsent({ aiDataConsent: false, aiDataConsentVersion: v })).toBe(false);
    expect(consent.hasCurrentConsent({})).toBe(false);
  });

  it('rule: every signed-in AI route ties its consent check to the consent version before any provider call', () => {
    const misses = [];
    for (const r of AI_ROUTES) {
      const block = blockFrom(read(r.file), r.start);
      if (!block) { misses.push(`${r.name}: route not found in ${r.file}`); continue; }
      if (block.text.search(/consentResponse\(/) < 0) { misses.push(`${r.name} (${r.file}:${block.line}): no consent gate`); continue; }
      if (!VERSION_AWARE.test(block.text)) {
        misses.push(`${r.name} (${r.file}:${block.line}): consent gate ignores the consent version`);
      }
    }
    expect(misses).toEqual([]);
  });

  it('rule: the OpenRouter decision in lib/ai-client.js or lib/ai-router.js depends on the consent version, so no caller can bypass it', () => {
    const both = read('lib/ai-client.js') + read('lib/ai-router.js');
    expect(VERSION_AWARE.test(both)).toBe(true);
  });

  it('POST /api/auth/ai-consent records the consent version the client agreed to', () => {
    const block = blockFrom(read('api_server.js'), /router\.post\('\/auth\/ai-consent'/);
    expect(block).not.toBeNull();
    expect(block.text).toMatch(/version/i);
  });

  it('GET /api/auth/me returns the stored consent version, so old-consent users can be asked again', () => {
    const me = blockFrom(read('api_server.js'), /router\.get\('\/auth\/me'/);
    expect(me).not.toBeNull();
    expect(me.text).toMatch(/aiDataConsentVersion|consentVersion|aiConsentCurrent/);
  });

  it('the disclosure text is served by the server with its version, so the next wording change needs no binary', () => {
    const all = ['api_server.js', 'server.js'].map(read).join('\n');
    expect(all).toMatch(/\.(get)\(\s*'\/(api\/)?(ai\/)?(consent-disclosure|ai-disclosure|disclosure|ai-consent\/disclosure|consent\/disclosure)'/);
  });
});

describe('I3: account deletion on the server', () => {
  it('a failed Stripe cancellation stops deletion instead of continuing', () => {
    const block = blockFrom(read('api_server.js'), /router\.delete\('\/auth\/account'/);
    expect(block).not.toBeNull();
    expect(block.text).not.toMatch(/stripe cancel failed \(continuing\)/);
    const del = block.text.indexOf('DELETE FROM users');
    const catchIdx = block.text.search(/catch \(e\) \{/);
    expect(del).toBeGreaterThan(0);
    expect(catchIdx).toBeGreaterThan(0);
    expect(block.text.slice(catchIdx, del)).toMatch(/return res\.status\(5\d\d\)/);
  });
});

const MANIFESTS = ['lib/ai-disclosure-manifest.js', 'lib/ai-disclosure.js', 'shared/ai-disclosure-manifest.js'];

describe('S2: disclosure of what is sent to AI providers', () => {
  it('one manifest of fields per AI feature exists', () => {
    expect(MANIFESTS.some((f) => fs.existsSync(path.join(ROOT, f)))).toBe(true);
  });

  it('the privacy policy names allergies, which coach chat sends', () => {
    expect(read('api_server.js')).toMatch(/Allergies: /);
    expect(read('public/privacy.html')).toMatch(/allerg/i);
  });

  it('rule: every data label the AI prompts add is named in the privacy policy or the manifest', () => {
    const manifestFile = MANIFESTS.find((f) => fs.existsSync(path.join(ROOT, f)));
    const disclosed = read('public/privacy.html') + (manifestFile ? read(manifestFile) : '');
    const labels = new Set();
    for (const f of ['api_server.js', 'meal-planner.js']) {
      for (const m of read(f).matchAll(/(?:lines\.push\(|put\()\s*[`']([A-Z][A-Za-z ]{2,40}): /g)) labels.add(m[1].trim());
      for (const m of read(f).matchAll(/^\s*`([A-Z][A-Za-z ]{2,40}): /gm)) labels.add(m[1].trim());
    }
    const synonym = {
      Body: /\bage\b[\s\S]*\bweight\b/i,
      Sex: /\bsex\b|\bgender\b/i,
      'Height cm': /height/i,
      'Weight kg': /weight/i,
      'Calorie target': /calorie target/i,
    };
    const missing = [...labels].filter((l) => {
      const re = synonym[l] || new RegExp(l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      return !re.test(disclosed);
    });
    expect([...labels].length).toBeGreaterThan(3);
    expect(missing).toEqual([]);
  });

  it('the web AI consent dialog names the providers instead of "an AI provider"', () => {
    const html = read('public/app.html');
    const i = html.indexOf('<div class="modal-overlay" id="modal-ai-consent"');
    expect(i).toBeGreaterThan(0);
    const dialog = html.slice(i, i + 1500);
    expect(dialog).not.toMatch(/to an AI provider/);
    expect(dialog).toMatch(/OpenRouter/);
  });
});

describe('I7: listing age rating', () => {
  it('the App Store listing says 18+, matching the terms', () => {
    const m = /## AGE RATING\s*\n+([^\n]+)/.exec(read('appstore-metadata.md'));
    expect(m && m[1].trim()).toBe('18+');
  });
});
