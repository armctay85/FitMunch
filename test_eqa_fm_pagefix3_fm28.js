'use strict';
/**
 * EQA FM-28 lock for fm-pagefix-3 (LOCKED, owned by Elite QA, Sat 5 Dec 2026; commit UNCHANGED at repo root, do not edit).
 * Companion to test_eqa_fm_pagefix3.js (that file is unchanged). Red on main 57e992d for one reason: for-pts line 184
 * still says "Assign to individuals or groups" and "portal" (no group-assign route exists on main).
 * Also pins no feature loss: the six feature cards, the card headings, and the per-client assign-plan route all stay.
 */
const fs = require('fs');
const path = require('path');
const ROOT = process.env.EQA_REPO || __dirname;
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const strip = (h) => h.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
const text = (h) => strip(h).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const html = read('public/for-pts.html');
const cards = [...html.matchAll(/<div class="feat">\s*<h3>([\s\S]*?)<\/h3>\s*<p>([\s\S]*?)<\/p>\s*<\/div>/g)].map((m) => ({ h: m[1].trim(), p: m[2].trim() }));
const assignCard = () => cards.find((c) => c.h === 'Assign meal and workout plans');

describe('FM-28 for-pts assign card copy', () => {
  test('the Assign meal and workout plans card exists (heading kept)', () => {
    expect(assignCard() !== undefined).toBe(true);
  });
  test('card paragraph reads exactly the approved sentence', () => {
    const c = assignCard();
    expect(c && c.p).toBe('Build plans once. Assign to each client. Plans appear directly in their FitMunch account, no more emailing PDFs.');
  });
  test('no group or individuals assign claim anywhere in for-pts customer copy', () => {
    const t = text(html);
    expect(/individuals or groups/i.test(t)).toBe(false);
    expect(/assign[^.]{0,40}\bgroups?\b/i.test(t)).toBe(false);
    expect(/to groups/i.test(t)).toBe(false);
  });
  test('claim is gone from every other public html and lib file (no stray copy)', () => {
    const dirs = ['public', 'lib'];
    const hits = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
        const rel = d + '/' + e.name;
        if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'assets') walk(rel); continue; }
        if (!/\.(html|js|json|md|txt|xml)$/.test(e.name)) continue;
        if (/individuals or groups/i.test(fs.readFileSync(path.join(ROOT, rel), 'utf8'))) hits.push(rel);
      }
    };
    dirs.forEach((d) => { if (fs.existsSync(path.join(ROOT, d))) walk(d); });
    expect(hits).toEqual([]);
  });
  test('card paragraph has no em dash and no portal word', () => {
    const c = assignCard();
    expect(c !== undefined).toBe(true);
    expect(/\u2014/.test(c.p)).toBe(false);
    expect(/portal/i.test(c.p)).toBe(false);
  });
});

describe('FM-28 no feature loss', () => {
  test('all six feature cards remain, same headings in the same order', () => {
    expect(cards.map((c) => c.h)).toEqual([
      'Client roster dashboard', 'Receipt scanner', 'Assign meal and workout plans',
      'Invite link onboarding', 'Client sharing, free marketing', 'AI coaching insights',
    ]);
  });
  test('the other five cards keep their paragraphs byte-identical', () => {
    const by = Object.fromEntries(cards.map((c) => [c.h, c.p]));
    expect(by['Receipt scanner']).toBe('Clients snap their supermarket receipt. FitMunch reads every item and calculates macros automatically. Daily logging goes from chore to habit.');
    expect(by['Invite link onboarding']).toBe('Share one link. Clients register, join your roster, and see their assigned plans. No manual setup.');
    for (const h of ['Client roster dashboard', 'Client sharing, free marketing', 'AI coaching insights']) {
      expect((by[h] || '').length).toBeGreaterThan(20);
    }
  });
  test('the per-client assign route the new wording relies on still exists with trainer auth', () => {
    const s = read('api_server.js');
    expect(s).toMatch(/router\.post\('\/clients\/:clientId\/assign-plan',\s*authMiddleware,\s*requireTrainer/);
    expect(s).toMatch(/Not your client/);
  });
  test('Coach plan prices on for-pts unchanged (A$39 x3, A$79 x3)', () => {
    expect((html.match(/A\$39/g) || []).length).toBe(3);
    expect((html.match(/A\$79/g) || []).length).toBe(3);
  });
});
