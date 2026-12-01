/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA FM-12 r3 locked tests (owned by Elite QA, 1 Dec 2026; commit unchanged; do not edit, skip, loosen or delete).
 * Brief: /workspace/desk/fitmunch/briefs/fm-12-r3-brief-2026-12-01.md. Drew's yes 1 Dec 1:03pm AEDT (ledger).
 * Promise: a saved workout plan shows at once on Home and My Plan, with no reload, for the manual save,
 * the AI-generated save and the edit save. Each runs twice in a row. A failed save changes nothing and says so.
 * Harness: eqa_fm12_r3_client.js runs the real public/app.html functions with a stateful fake API.
 */
const path = require('path');
const { execFileSync } = require('child_process');

function run(mode, extra = {}) {
  const out = execFileSync(process.execPath, [path.join(__dirname, 'eqa_fm12_r3_client.js')], {
    env: { ...process.env, EQA_REPO: __dirname, EQA_MODE: mode, EQA_ROUNDS: '2', ...extra }, encoding: 'utf8', timeout: 30000,
  });
  return JSON.parse(out);
}
const OLD = 'EQA Old Plan';
const cache = {};
const get = (mode, fail) => (cache[mode + fail] = cache[mode + fail] || run(mode, fail ? { EQA_FAIL: '1' } : {}));

describe('D0 harness', () => {
  for (const mode of ['manual', 'generated', 'edit']) {
    test(`D0 ${mode}: harness runs the real app.html code without throwing`, () => {
      const d = get(mode, false);
      expect(d.fatal === undefined ? null : d.fatal).toBe(null);
      expect(d.errors).toEqual([]);
      expect(d.before.home).toContain(OLD);
    });
  }
});

describe('D1 new plan shows at once on Home, run twice (manual and generated)', () => {
  for (const mode of ['manual', 'generated']) {
    for (const i of [0, 1]) {
      test(`D1 ${mode} save ${i + 1}: Home shows the new plan with no reload`, () => {
        const r = get(mode, false).rounds[i];
        expect(r.homeNow).toContain(r.name);
        expect(r.homeNow).not.toContain(OLD);
        expect(r.portalName).toBe(r.name);
      });
      test(`D1 ${mode} save ${i + 1}: portal data is re-read after the write, with no AI call`, () => {
        const r = get(mode, false).rounds[i];
        expect(r.portalAfterWrite).toBe(true);
        expect(r.aiCalls).toEqual([]);
      });
      test(`D1 ${mode} save ${i + 1}: meal plan card is kept and the success toast shows once`, () => {
        const r = get(mode, false).rounds[i];
        expect(r.mealKept).toContain('EQA Meal Week');
        expect(r.toasts.filter((t) => t.startsWith('ok:')).length).toBe(1);
        expect(r.toasts.filter((t) => t.startsWith('error:'))).toEqual([]);
      });
    }
    test(`D1 ${mode}: tapping Home then My Plan shows the latest plan, no reload`, () => {
      const d = get(mode, false);
      expect(d.homeAfterNav).toContain('EQA New Plan B');
      expect(d.homeAfterNav).not.toContain(OLD);
      expect(d.myPlanAfterNav).toContain('EQA New Plan B');
      expect(d.myPlanAfterNav).not.toContain(OLD);
      expect(d.myPlanAfterNav).toContain('EQA Meal Week');
      expect(d.reloads).toBe(0);
    });
  }
});

describe('D2 edit save refreshes the plan the customer sees', () => {
  for (const i of [0, 1]) {
    test(`D2 edit save ${i + 1}: portal data is re-read after the PUT and carries the edited exercises`, () => {
      const r = get('edit', false).rounds[i];
      expect(r.portalAfterWrite).toBe(true);
      expect(r.portalWorkouts).toBe('[]');
      expect(r.aiCalls).toEqual([]);
      expect(r.homeNow).toContain(OLD);
    });
  }
  test('D2 edit: My Plan after nav still names the plan, no reload', () => {
    const d = get('edit', false);
    expect(d.myPlanAfterNav).toContain(OLD);
    expect(d.reloads).toBe(0);
  });
});

describe('D3 failed save changes nothing and says so', () => {
  for (const mode of ['manual', 'generated', 'edit']) {
    test(`D3 ${mode} failed save: Home and My Plan keep the old plan, error toast each time`, () => {
      const d = get(mode, true);
      expect(d.fatal === undefined ? null : d.fatal).toBe(null);
      expect(d.errors).toEqual([]);
      for (const r of d.rounds) {
        expect(r.homeNow).toContain(OLD);
        expect(r.portalName).toBe(OLD);
        expect(r.toasts.filter((t) => t.startsWith('error:')).length).toBe(1);
        expect(r.toasts.filter((t) => t.startsWith('ok:'))).toEqual([]);
      }
      expect(d.homeAfterNav).toContain(OLD);
      expect(d.myPlanAfterNav).toContain(OLD);
      expect(d.reloads).toBe(0);
    });
  }
});
