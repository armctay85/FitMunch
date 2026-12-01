/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA FM-12 r4 locked tests (owned by Elite QA, 1 Dec 2026; commit unchanged; do not edit, skip, loosen or delete).
 * Brief: /workspace/desk/fitmunch/briefs/fm-12-third-miss-design-review-2026-12-01.md (sections 5-7).
 * Promise: after a manual, AI-generated or edit save, Home and My Plan never paint the previous plan as current.
 * While the re-read of /portal/me is still in flight, a tap on Home or My Plan shows either the new plan or a
 * loading state (any non-empty card that does not name the previous plan). When the re-read lands, both show the
 * new plan. The plan name field clears after a successful manual save. Two saves in a row per mode.
 * Harness: eqa_fm12_r4_client.js holds every post-write /portal/me read until it releases it.
 * The r3 locks (test_eqa_fm12_r3_display.js) stay in place and must stay green.
 */
const path = require('path');
const { execFileSync } = require('child_process');

function run(mode, extra = {}) {
  const out = execFileSync(process.execPath, [path.join(__dirname, 'eqa_fm12_r4_client.js')], {
    env: { ...process.env, EQA_REPO: __dirname, EQA_MODE: mode, EQA_ROUNDS: '2', ...extra }, encoding: 'utf8', timeout: 30000,
  });
  return JSON.parse(out);
}
const OLD = 'EQA Old Plan';
const NAMES = ['EQA New Plan A', 'EQA New Plan B'];
const prev = (i) => (i === 0 ? OLD : NAMES[i - 1]);
const cache = {};
const get = (mode, fail) => (cache[mode + fail] = cache[mode + fail] || run(mode, fail ? { EQA_FAIL: '1' } : {}));
const filled = (s) => String(s || '').replace(/\s+/g, '').length > 0;

describe('T0 harness', () => {
  for (const mode of ['manual', 'generated', 'edit']) {
    test(`T0 ${mode}: real app.html code runs, page load shows the old plan, the re-read is in flight at the tap`, () => {
      const d = get(mode, false);
      expect(d.fatal === undefined ? null : d.fatal).toBe(null);
      expect(d.errors).toEqual([]);
      expect(d.before.home).toContain(OLD);
      for (const r of d.rounds) expect(r.portalAfterWrite).toBe(true);
    });
  }
});

describe('T1 no stale frame while the re-read is in flight (manual and generated, twice)', () => {
  for (const mode of ['manual', 'generated']) {
    for (const i of [0, 1]) {
      test(`T1 ${mode} save ${i + 1}: Home tapped mid re-read shows the new plan or a loading state, never the previous plan`, () => {
        const r = get(mode, false).rounds[i];
        for (const f of [r.inflightHomeFirst, r.inflightHomeSettled]) {
          expect(filled(f)).toBe(true);
          expect(f).not.toContain(prev(i));
        }
      });
      test(`T1 ${mode} save ${i + 1}: My Plan tapped mid re-read shows the new plan or a loading state, never the previous plan`, () => {
        const r = get(mode, false).rounds[i];
        for (const f of [r.inflightPlanFirst, r.inflightPlanSettled]) expect(f).not.toContain(prev(i));
      });
    }
  }
});

describe('T2 when the re-read lands, Home and My Plan show the new plan (manual and generated, twice)', () => {
  for (const mode of ['manual', 'generated']) {
    for (const i of [0, 1]) {
      test(`T2 ${mode} save ${i + 1}: Home and My Plan name the new plan, not the previous one`, () => {
        const r = get(mode, false).rounds[i];
        expect(r.portalName).toBe(NAMES[i]);
        expect(r.afterHome).toContain(NAMES[i]);
        expect(r.afterHome).not.toContain(prev(i));
        expect(r.afterPlan).toContain(NAMES[i]);
        expect(r.afterPlan).not.toContain(prev(i));
        expect(r.afterPlan).toContain('EQA Meal Week');
        expect(r.mealKeptHome).toContain('EQA Meal Week');
      });
    }
    test(`T2 ${mode}: tapping Home then My Plan later shows plan B, no reload`, () => {
      const d = get(mode, false);
      expect(d.homeAfterNav).toContain(NAMES[1]);
      expect(d.homeAfterNav).not.toContain(OLD);
      expect(d.myPlanAfterNav).toContain(NAMES[1]);
      expect(d.myPlanAfterNav).not.toContain(OLD);
      expect(d.reloads).toBe(0);
    });
  }
});

describe('T3 the plan name field clears after a successful manual save', () => {
  for (const i of [0, 1]) {
    test(`T3 manual save ${i + 1}: #wp-name is empty after the save`, () => {
      expect(get('manual', false).rounds[i].nameField).toBe('');
    });
  }
});

describe('T4 edit save: no blank or broken frame mid re-read, edited plan shown after', () => {
  for (const i of [0, 1]) {
    test(`T4 edit save ${i + 1}: Home mid re-read is not blank, Home and My Plan name the plan after`, () => {
      const r = get('edit', false).rounds[i];
      expect(filled(r.inflightHomeFirst)).toBe(true);
      expect(filled(r.inflightHomeSettled)).toBe(true);
      expect(r.afterHome).toContain(OLD);
      expect(r.afterPlan).toContain(OLD);
      expect(r.portalName).toBe(OLD);
    });
  }
});

describe('T5 guards on every successful save', () => {
  for (const mode of ['manual', 'generated', 'edit']) {
    test(`T5 ${mode}: at most 2 /portal/me reads per save including the taps, no AI call, one success toast, no reload`, () => {
      const d = get(mode, false);
      for (const r of d.rounds) {
        expect(r.portalMeCount <= 2 ? 2 : r.portalMeCount).toBe(2);
        expect(r.aiCalls).toEqual([]);
        expect(r.toasts.filter((t) => t.startsWith('ok:')).length).toBe(1);
        expect(r.toasts.filter((t) => t.startsWith('error:'))).toEqual([]);
      }
      expect(d.reloads).toBe(0);
    });
  }
});

describe('T6 failed save changes nothing and says so', () => {
  for (const mode of ['manual', 'generated', 'edit']) {
    test(`T6 ${mode} failed save: Home and My Plan keep the old plan, one error toast each time, no reload`, () => {
      const d = get(mode, true);
      expect(d.fatal === undefined ? null : d.fatal).toBe(null);
      expect(d.errors).toEqual([]);
      for (const r of d.rounds) {
        expect(r.afterHome).toContain(OLD);
        expect(r.portalName).toBe(OLD);
        expect(r.toasts.filter((t) => t.startsWith('error:')).length).toBe(1);
        expect(r.toasts.filter((t) => t.startsWith('ok:'))).toEqual([]);
        if (mode === 'manual') expect(r.nameField).toBe(r.name);
      }
      expect(d.homeAfterNav).toContain(OLD);
      expect(d.myPlanAfterNav).toContain(OLD);
      expect(d.reloads).toBe(0);
    });
  }
});
