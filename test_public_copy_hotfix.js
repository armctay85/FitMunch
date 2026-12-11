/** Public copy guard: the only GST sentence is "No GST is charged.", and no internal campaign tags or words ship. */
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, 'public');
const TEXT_EXT = /\.(html|js|mjs|json|xml|txt|webmanifest|css|svg)$/i;

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (TEXT_EXT.test(name)) out.push(p);
  }
  return out;
}

function decodeAll(s) {
  let prev;
  let cur = s.replace(/&amp;/gi, '&');
  for (let i = 0; i < 3 && cur !== prev; i += 1) {
    prev = cur;
    try { cur = decodeURIComponent(cur); } catch (_) { cur = cur.replace(/%([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))); }
  }
  return cur;
}

function visibleText(src) {
  return src
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ');
}

const FILES = walk(PUBLIC);
const rel = (f) => path.relative(__dirname, f);

describe('public copy hotfix', () => {
  test('terms carries exactly "No GST is charged."', () => {
    const html = fs.readFileSync(path.join(PUBLIC, 'terms.html'), 'utf8');
    expect(visibleText(html)).toContain('No GST is charged.');
    expect(visibleText(html)).toContain('If your email or card has already had a FitMunch trial, there is no free trial and you\'re charged when you subscribe.');
    expect(visibleText(html)).toContain('If you subscribe in the FitMunch iOS app, Apple bills your Apple ID and the subscription renews automatically unless you turn it off at least 24 hours before the current period ends. Manage or cancel it in your iPhone Settings under your name, then Subscriptions.');
  });

  // EQA lock FM-78 (1 Dec 2026). FM-79 not gated: iOS PaywallView.swift:275 and
  // SettingsViewModel.swift:138 open this /terms page, so the Apple ID paragraph stays
  // locked above until Drew rules on iOS-scoped wording.
  const FM78_PAGES = ['refund.html', 'terms.html'];

  test('FM-78: refund and terms visible text carries no "Stripe"', () => {
    const hits = [];
    for (const page of FM78_PAGES) {
      const text = visibleText(fs.readFileSync(path.join(PUBLIC, page), 'utf8'));
      const m = text.match(/[^.]*\bstripe\b[^.]*\.?/gi);
      if (m) hits.push(...m.map((x) => `${page}: ${x.trim()}`));
    }
    expect(hits).toEqual([]);
  });

  test('FM-78: the swapped line reads "Payments are processed with secure card payment." on both pages', () => {
    for (const page of FM78_PAGES) {
      const text = visibleText(fs.readFileSync(path.join(PUBLIC, page), 'utf8'));
      expect(text).toContain('Payments are processed with secure card payment.');
      expect(text).toContain('No GST is charged.');
    }
  });

  test('FM-78: terms Payments paragraph keeps its trial, cancel and refund wording', () => {
    const text = visibleText(fs.readFileSync(path.join(PUBLIC, 'terms.html'), 'utf8'));
    for (const s of [
      'Paid plans start with a 14-day trial.',
      'Cancel before the trial ends and you are not charged.',
      'Cancel anytime in billing; access continues to the end of the paid period.',
      'Refunds after a charge are at our discretion.',
    ]) expect(text).toContain(s);
  });

  test('FM-78: privacy still discloses Stripe as the payments processor', () => {
    const text = visibleText(fs.readFileSync(path.join(PUBLIC, 'privacy.html'), 'utf8'));
    expect(text).toContain('Payments: Stripe.');
  });

  test('FM-78: refund and terms carry no em dash and no "Pty Ltd"', () => {
    for (const page of FM78_PAGES) {
      const raw = fs.readFileSync(path.join(PUBLIC, page), 'utf8');
      expect(raw).not.toMatch(/\u2014|&mdash;|&#8212;|&#x2014;/i);
      expect(visibleText(raw)).not.toMatch(/Pty\.? Ltd/i);
    }
  });

  test('the only GST sentence in any public file is "No GST is charged."', () => {
    const hits = [];
    for (const f of FILES) {
      const raw = fs.readFileSync(f, 'utf8').replace(/gstatic/gi, '');
      const text = /\.html$/i.test(f) ? visibleText(raw) : raw;
      const sentences = text.match(/[^.!?<>"'`]*\bGST\b[^.!?<>"'`]*[.!?]?/g) || [];
      for (const s of sentences) {
        if (s.trim() !== 'No GST is charged.') hits.push(`${rel(f)}: ${s.trim().slice(0, 120)}`);
      }
    }
    expect(hits).toEqual([]);
  });

  test('no internal campaign tags in any public link, after decoding', () => {
    const banned = /utm_[a-z]+=[^&"'\s#)]*(mrr|sprint|value_first|desk|ladder|sku|\bqa\b)/i;
    const hits = [];
    for (const f of FILES) {
      decodeAll(fs.readFileSync(f, 'utf8')).split('\n').forEach((line, i) => {
        if (banned.test(line)) hits.push(`${rel(f)}:${i + 1}`);
      });
    }
    expect(hits).toEqual([]);
  });

  test('no internal words in visible page text', () => {
    const words = /\b(MRRs?|mrr_\w+|sprint|value[_ ]first|OpenClaw|Mission Control|Pty Ltd|SKU ladder)\b/i;
    const hits = [];
    for (const f of FILES.filter((x) => /\.html$/i.test(x))) {
      const m = visibleText(fs.readFileSync(f, 'utf8')).match(words);
      if (m) hits.push(`${rel(f)}: ${m[0]}`);
    }
    expect(hits).toEqual([]);
  });
});
