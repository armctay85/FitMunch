'use strict';
// EQA LOCKED (1 Dec 2026, Elite QA). iOS b12 r3 paywall-id class. Commit UNCHANGED. Static, no simulator.
// Rule: in SwiftUI an .accessibilityIdentifier on a CONTAINER replaces its children's identifiers unless the same
// modifier chain first applies .accessibilityElement(children: .contain). Every paywall plan card must keep
// its own "paywall-plan-<id>" identifier on the card's Button.
// Run under jest (repo root = parent of this file's folder) or the EQA shim with EQA_REPO=<repo root>.
const fs = require('fs');
const path = require('path');
const ROOT = process.env.EQA_REPO || process.argv[2] || path.resolve(__dirname, '..');
// Plain layout containers are not accessibility elements, so an identifier on them propagates to every child.
const CONTAINERS = /^(VStack|HStack|ZStack|LazyVStack|LazyHStack|LazyVGrid|LazyHGrid|Grid|GridRow|Group)$/;

function swiftFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) swiftFiles(p, out); else if (/Paywall.*\.swift$/.test(e.name)) out.push(p);
  }
  return out;
}
function strip(src) { // blank out comments and string bodies, keep length so indexes match
  return src.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/"(?:\\.|[^"\\\n])*"/g, (m) => '"' + ' '.repeat(m.length - 2) + '"');
}
// For each .accessibilityIdentifier(...) find the base view of its modifier chain.
function findings(file) {
  const raw = fs.readFileSync(file, 'utf8'); const s = strip(raw); const out = [];
  const re = /\.accessibilityIdentifier\s*\(/g; let m;
  while ((m = re.exec(s))) {
    let i = m.index; let chain = '';
    // walk back over previous modifiers: .name(...) blocks, whitespace
    for (;;) {
      let j = i - 1; while (j >= 0 && /\s/.test(s[j])) j--;
      if (s[j] === ')') { // a modifier call or the base call's args
        let d = 0, k = j; for (; k >= 0; k--) { if (s[k] === ')') d++; else if (s[k] === '(') { d--; if (!d) break; } }
        let n = k - 1; while (n >= 0 && /[\w.]/.test(s[n])) n--;
        const name = s.slice(n + 1, k);
        if (name.startsWith('.')) { chain = name + ' ' + raw.slice(k, j + 1) + ' ' + chain; i = n + 1; continue; }
        out.push({ base: name, chain, at: m.index }); break;
      }
      if (s[j] === '}') { // trailing closure base
        let d = 0, k = j; for (; k >= 0; k--) { if (s[k] === '}') d++; else if (s[k] === '{') { d--; if (!d) break; } }
        let n = k - 1; while (n >= 0 && /\s/.test(s[n])) n--;
        if (s[n] === ')') { let d2 = 0, q = n; for (; q >= 0; q--) { if (s[q] === ')') d2++; else if (s[q] === '(') { d2--; if (!d2) break; } } n = q - 1; }
        let e = n; while (e >= 0 && /[\w.]/.test(s[e])) e--;
        const name = s.slice(e + 1, n + 1);
        if (name.startsWith('.')) { chain = name + ' ' + chain; i = e + 1; continue; }
        out.push({ base: name, chain, at: m.index }); break;
      }
      out.push({ base: '?', chain, at: m.index }); break;
    }
  }
  const line = (at) => raw.slice(0, at).split('\n').length;
  const arg = (at) => { const o = s.indexOf('(', at); let d = 0, k = o; for (; k < s.length; k++) { if (s[k] === '(') d++; else if (s[k] === ')') { d--; if (!d) break; } } return raw.slice(o + 1, k).trim(); };
  return out.map((f) => ({ ...f, file: path.relative(ROOT, file), line: line(f.at), id: arg(f.at) }));
}

describe('EQA b12 r3 paywall-id class (locked 1 Dec 2026)', () => {
  const files = swiftFiles(path.join(ROOT, 'FitMunch'));
  it('PI0 paywall Swift files are found (PaywallView.swift present)', () => {
    expect(files.some((f) => /PaywallView\.swift$/.test(f))).toBe(true);
  });
  const all = files.flatMap(findings);
  it('PI1 no paywall stack/group identifier silently overwrites its children (chain must set .accessibilityElement(children:) first)', () => {
    const bad = all.filter((f) => CONTAINERS.test(f.base) && !/\.accessibilityElement\s*\(\s*children:/.test(f.chain))
      .map((f) => `${f.file}:${f.line} ${f.base} ${f.id}`);
    expect(bad).toEqual([]);
  });
  it('PI2 the plans list container keeps "paywall-plans" (no feature removal) and is .contain', () => {
    const c = all.filter((f) => f.id === '"paywall-plans"');
    expect(c.length).toBe(1);
    expect(/\.accessibilityElement\s*\(\s*children:\s*\.contain/.test(c[0].chain)).toBe(true);
  });
  it('PI3 every plan card Button carries its own "paywall-plan-\\(plan.id)" identifier', () => {
    const c = all.filter((f) => f.id === '"paywall-plan-\\(plan.id)"');
    expect(c.length).toBeGreaterThan(0);
    expect(c.every((f) => f.base === 'Button')).toBe(true);
  });
  it('PI4 no other identifier is applied to the plan-card Button chain after the per-plan id (last one wins)', () => {
    const src = fs.readFileSync(files.find((f) => /PaywallView\.swift$/.test(f)), 'utf8');
    const i = src.indexOf('.accessibilityIdentifier("paywall-plan-\\(plan.id)")');
    expect(i).toBeGreaterThan(-1);
    const tail = src.slice(i + 10, src.indexOf('\n    }', i));
    expect(/\.accessibilityIdentifier\s*\(/.test(tail)).toBe(false);
  });
});

