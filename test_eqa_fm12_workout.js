/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA FM-12/71 locked public tests (owned by Elite QA; commit unchanged; do not edit, skip, loosen or delete).
 * Brief: /workspace/desk/fitmunch/briefs/fm-12-71-workout-save-brief-2026-12-01.md, section 3.
 *   W2  client nav has Workout Planner at 1440 (sidebar-client) and at 390 (client mobile nav), PT nav keeps it.
 *   W3  goal-shaped exercises: every goal the Workout Planner offers gives a different exercise list from the
 *       builder fallback, for every days-per-week and level. A goal mentioned only in summary text is not a pass.
 * W1 and W4 (persistence after reload, structural fallback) are in test_eqa_fm12_workout_pg.js (real Postgres).
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
const html = fs.readFileSync(path.join(ROOT, 'public/app.html'), 'utf8');

function block(startRe, endStr) {
  const m = startRe.exec(html);
  if (!m) throw new Error('not found: ' + startRe);
  const end = html.indexOf(endStr, m.index);
  return html.slice(m.index, end < 0 ? html.length : end + endStr.length);
}
function arrayLiteral(name) {
  const m = new RegExp('const\\s+' + name + '\\s*=\\s*\\[').exec(html);
  if (!m) throw new Error('app.html has no array ' + name);
  const end = html.indexOf('];', m.index);
  return vm.runInNewContext(html.slice(m.index + m[0].length - 1, end + 1));
}
const opensPlanner = (tag) => /nav\(\s*['"]workout-plans['"]\s*\)|data-nav=["']workout-plans["']/.test(tag);
function plannerButtons(navHtml) {
  return (navHtml.match(/<(button|a)\b[^>]*>[\s\S]*?<\/\1>/g) || []).filter(opensPlanner);
}
function goalOptions() {
  const sel = block(/<select[^>]*id="wpg-goal"[^>]*>/, '</select>');
  const vals = [...sel.matchAll(/<option[^>]*value="([^"]+)"/g)].map((m) => m[1]);
  return vals;
}

describe('EQA FM-12/71 W2: free (client) nav has Workout Planner at 390 and 1440', () => {
  it('W2a 1440: sidebar-client has a Workout Planner control that opens the Workout Planner view', () => {
    const nav = block(/<nav[^>]*id="sidebar-client"[^>]*>/, '</nav>');
    const btns = plannerButtons(nav);
    expect(btns.length).toBeGreaterThan(0);
    expect(btns.some((b) => /workout\s*planner/i.test(b.replace(/<[^>]+>/g, ' ')))).toBe(true);
    expect(html).toMatch(/<div[^>]*class="view"[^>]*id="view-workout-plans"/);
  });
  it('W2b 390: the client mobile nav (clientMain or clientMore) has a workout-plans item labelled as the planner', () => {
    const items = arrayLiteral('clientMain').concat(arrayLiteral('clientMore'));
    const hit = items.filter((i) => i && i.id === 'workout-plans');
    expect(hit.length).toBe(1);
    expect(hit[0].label).toMatch(/workout|program/i);
  });
  it('W2c no feature removal: the PT sidebar and ptMore keep Workout Planner', () => {
    const nav = block(/<nav[^>]*id="sidebar-pt"[^>]*>/, '</nav>');
    expect(plannerButtons(nav).length).toBeGreaterThan(0);
    expect(arrayLiteral('ptMore').concat(arrayLiteral('ptMain')).some((i) => i && i.id === 'workout-plans')).toBe(true);
  });
});

describe('EQA FM-12/71 W3: goal-shaped builder programs', () => {
  const { buildWorkoutPlan } = require('./lib/workout-builder');
  const exercises = (goal, daysPerWeek, level) => {
    const out = buildWorkoutPlan({ goal, level, daysPerWeek, equipment: 'full gym', sessionMinutes: 45 });
    expect(out && out.plan && Array.isArray(out.plan.workouts)).toBe(true);
    expect(out.plan.workouts.length).toBeGreaterThan(0);
    return out.plan.workouts.map((w) => `${w.day}|${String(w.name).toLowerCase()}|${w.sets}|${w.reps}`).join('\n');
  };
  const GOALS = goalOptions();

  it('W3a the planner offers at least muscle gain and a fat loss goal', () => {
    expect(GOALS).toContain('muscle_gain');
    expect(GOALS.some((g) => /lose|fat/.test(g))).toBe(true);
    expect(GOALS.length).toBeGreaterThan(3);
  });

  for (const days of [1, 2, 3, 4, 5, 6, 7]) {
    for (const level of ['beginner', 'intermediate', 'advanced']) {
      it(`W3b ${days} days, ${level}: every pair of planner goals gives a different exercise list`, () => {
        const progs = GOALS.map((g) => [g, exercises(g, days, level)]);
        for (let i = 0; i < progs.length; i += 1) {
          for (let j = i + 1; j < progs.length; j += 1) {
            expect(`${progs[i][0]} vs ${progs[j][0]}: ${progs[i][1] === progs[j][1] ? 'SAME' : 'differ'}`)
              .toBe(`${progs[i][0]} vs ${progs[j][0]}: differ`);
          }
        }
      });
    }
  }

  it('W3c muscle_gain and fat loss (lose_weight and the fat_loss alias) differ in exercise NAMES, not only sets or reps', () => {
    for (const days of [3, 4]) {
      // Names are compared with any bracketed text and goal words removed, so "Squat (fat loss)" vs "Squat" is the SAME exercise.
      const norm = (n) => String(n).toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
        .replace(/\b(fat|loss|lose|weight|muscle|gain|strength|general|fitness|goal|for|build)\b|[_:\-]/g, ' ').replace(/\s+/g, ' ').trim();
      const names = (g) => new Set(buildWorkoutPlan({ goal: g, level: 'intermediate', daysPerWeek: days }).plan.workouts.map((w) => norm(w.name)));
      const mg = names('muscle_gain');
      for (const fl of ['lose_weight', 'fat_loss']) {
        const f = names(fl);
        const onlyOne = [...mg].filter((n) => !f.has(n)).length + [...f].filter((n) => !mg.has(n)).length;
        expect(onlyOne).toBeGreaterThan(0);
      }
    }
  });

  it('W3d an unknown or missing goal still returns a full program (no throw, no empty list)', () => {
    for (const g of [undefined, '', 'nonsense_goal', null]) expect(exercises(g, 3, 'intermediate').length).toBeGreaterThan(0);
  });
});

describe('EQA FM-12/71 W4 (structural, no DB): preview stays empty', () => {
  it('W4f the /portal/me trainer-preview branch still returns workoutPlan: null (no own-plan fallback for previews)', () => {
    const src = fs.readFileSync(path.join(ROOT, 'api_server.js'), 'utf8');
    const start = src.indexOf("router.get('/portal/me'");
    expect(start).toBeGreaterThan(-1);
    const pv = src.indexOf('if (req.user.preview)', start);
    expect(pv).toBeGreaterThan(start);
    const end = src.indexOf('getUserById', pv);
    expect(end).toBeGreaterThan(pv);
    const ret = src.slice(pv, end);
    expect(ret).toMatch(/workoutPlan:\s*null/);
  });
});
