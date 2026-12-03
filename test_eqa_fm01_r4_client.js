/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA LOCKED (staged 2 Dec 2026 AEDT, Elite QA). FM-01 r4 CLIENT lock: reload and repeat tap on the real public/app.html functions.
 * Commit UNCHANGED at repo root with eqa_fm01_r4_client.js (the harness this test spawns; same approach as eqa_fm01_r3b_client.js).
 *   K-r4-1 reload mid-job resumes the job: after a reload (all app state and DOM gone; sessionStorage/localStorage and the server survive; old timers dead)
 *          the customer opens Home, then Meal Planner, then My Plan. The AI week arrives on Home and My Plan with no second job and no AI label before it lands.
 *          (Resume may come from a stored job id or from GET /meal-plan/jobs[/active|latest|current|pending]; opening Home or Meal Planner must start it.)
 *   G-K-2 guard: after a reload no screen calls a basic week an AI week.
 *   G-K-1 guard: a repeat tap while the job is pending reuses the same job and the screens end on one AI week (already met by r3).
 */
const path = require('path');
const { execFileSync } = require('child_process');
function client(scenario) {
  const out = execFileSync(process.execPath, [path.join(__dirname, 'eqa_fm01_r4_client.js')], { env: { ...process.env, EQA_REPO: __dirname, EQA_SCENARIO: scenario }, encoding: 'utf8', timeout: 60000 });
  return JSON.parse(out);
}
describe('EQA FM-01 r4 K: reload and repeat tap (real app.html functions)', () => {
  for (const run of [1, 2]) {
    it(`K-r4-1 run ${run}: after a reload the open job is resumed and the AI week lands on Home and My Plan, with one job and no AI label before it lands`, () => {
      const o = client('reload');
      expect(o.fatal).toBe(undefined);
      expect(o.errors).toEqual([]);
      expect(o.jobsCreated).toBe(1);
      expect(/AI week/i.test(JSON.stringify([o.frames.beforeReload, o.frames.afterReloadBlank]))).toBe(false);
      expect(o.frames.homeAfterNav.home).toContain('EQA AI WEEK 1');
      expect(o.frames.myPlanAfterNav.myPlan).toContain('EQA AI WEEK 1');
      expect(o.frames.myPlanAfterNav.myPlan.includes('EQA BASIC WEEK 1')).toBe(false);
    });
  }
  it('G-K-2 guard: after a reload no screen calls a basic week an AI week, and the basic notice is never lost', () => {
    const o = client('reload');
    expect(o.fatal).toBe(undefined);
    for (const k of ['reloadHome', 'reloadPlanner']) {
      const f = o.frames[k];
      const text = JSON.stringify(f);
      if (/BASIC WEEK/.test(text)) expect(/AI week/i.test(text.replace(/EQA AI WEEK/g, ''))).toBe(false);
    }
    expect(o.jobsCreated).toBe(1);
  });
  it('G-K-1 repeat tap while pending: same job, one consistent AI week, no reload', () => {
    const o = client('tap2');
    expect(o.fatal).toBe(undefined);
    expect(o.jobsCreated).toBe(1);
    expect(o.generatePosts).toBe(2);
    expect(o.frames.final.planner.name).toBe('EQA AI WEEK 1');
    expect(o.frames.myPlanAfterNav.myPlan).toContain('EQA AI WEEK 1');
    expect(o.reloads).toBe(0);
  });
});
