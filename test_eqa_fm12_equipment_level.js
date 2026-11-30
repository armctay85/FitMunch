'use strict';
/**
 * EQA LOCKED (1 Dec 2026 10:31am AEDT, Elite QA). FM-12/71 r2 Musts M1 (equipment) and M2 (level), rule level.
 * Commit UNCHANGED at r2 step 0, plus one jest testMatch line for this file (see README-lock.md).
 *   W5  equipment is honoured for every planner goal (#wpg-goal) and every #wpg-equipment option, 1 to 6 days:
 *       bodyweight lists no barbell, machine, cable, kettlebell, erg, rope, bike, box or weighted lift;
 *       home lists none of barbell, machine, cable, kettlebell, erg, rope, bike; gym and bodyweight programs differ by name.
 *   W6  level is honoured: beginners get no competition, paused, deficit, snatch-grip, weighted or jump variants;
 *       advanced general fitness gets no wall push-up; beginner and advanced differ in exercise NAMES, not only sets.
 * The wider goal x equipment x level x filtered grid stays in EQA's hidden set.
 */
const fs = require('fs');
const path = require('path');
const { buildWorkoutPlan } = require('./lib/workout-builder');

const html = fs.readFileSync(path.join(__dirname, 'public/app.html'), 'utf8');
function options(id) {
  const m = new RegExp('<select[^>]*id="' + id + '"[^>]*>').exec(html);
  if (!m) throw new Error('no #' + id);
  const sel = html.slice(m.index, html.indexOf('</select>', m.index));
  return [...sel.matchAll(/<option[^>]*value="([^"]+)"/g)].map((x) => x[1]);
}
const GOALS = options('wpg-goal');
const EQUIP = options('wpg-equipment');
const names = (goal, equipment, level, daysPerWeek) => {
  const out = buildWorkoutPlan({ goal, equipment, level, daysPerWeek, sessionMinutes: 45 });
  expect(out && out.plan && Array.isArray(out.plan.workouts) && out.plan.workouts.length > 0).toBe(true);
  return out.plan.workouts.map((w) => String(w.name));
};
const hit = (list, re) => { const bad = list.filter((n) => re.test(n)); return bad.length ? bad.join(', ') : 'none'; };
const NOT_BODYWEIGHT = /\b(barbell|machine|cable|kettlebell|erg|rope|bike|box|weighted|smith|leg press|lat pull-?down|bench press|dumbbell|band)\b/i;
const NOT_HOME = /\b(barbell|machine|cable|kettlebell|erg|rope|bike|smith|leg press|lat pull-?down)\b/i;
const NOT_BEGINNER = /\b(competition|paused|deficit|snatch-grip|snatch grip|weighted|jump|jumping)\b/i;
const norm = (n) => String(n).toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
  .replace(/\b(beginner|intermediate|advanced|easy|hard|level|fat|loss|lose|weight|muscle|gain|strength|general|fitness|goal|for|build)\b|[_:\-]/g, ' ').replace(/\s+/g, ' ').trim();

describe('EQA FM-12/71 W5: equipment honoured', () => {
  it('W5a the planner offers gym, home and bodyweight', () => {
    expect(EQUIP).toEqual(['gym', 'home', 'bodyweight']);
  });
  for (const goal of GOALS) {
    for (const level of ['beginner', 'intermediate', 'advanced']) {
      it(`W5b ${goal} / ${level}: bodyweight 1-6 days lists no equipment lifts`, () => {
        for (let d = 1; d <= 6; d += 1) expect(`${d}d: ${hit(names(goal, 'bodyweight', level, d), NOT_BODYWEIGHT)}`).toBe(`${d}d: none`);
      });
      it(`W5c ${goal} / ${level}: home 1-6 days uses only dumbbells, bands and bodyweight`, () => {
        for (let d = 1; d <= 6; d += 1) expect(`${d}d: ${hit(names(goal, 'home', level, d), NOT_HOME)}`).toBe(`${d}d: none`);
      });
    }
    it(`W5d ${goal}: gym and bodyweight programs differ in exercise names`, () => {
      const g = new Set(names(goal, 'gym', 'intermediate', 3).map(norm));
      const b = new Set(names(goal, 'bodyweight', 'intermediate', 3).map(norm));
      expect([...g].filter((n) => !b.has(n)).length + [...b].filter((n) => !g.has(n)).length).toBeGreaterThan(0);
    });
  }
});

describe('EQA FM-12/71 W6: level honoured', () => {
  for (const goal of GOALS) {
    for (const equipment of EQUIP) {
      it(`W6a ${goal} / ${equipment}: beginner 1-6 days has no competition, paused, deficit, snatch-grip, weighted or jump variants`, () => {
        for (let d = 1; d <= 6; d += 1) expect(`${d}d: ${hit(names(goal, equipment, 'beginner', d), NOT_BEGINNER)}`).toBe(`${d}d: none`);
      });
    }
    it(`W6b ${goal}: beginner and advanced (gym, 3 days) differ in exercise NAMES, not only sets`, () => {
      const b = new Set(names(goal, 'gym', 'beginner', 3).map(norm));
      const a = new Set(names(goal, 'gym', 'advanced', 3).map(norm));
      expect([...b].filter((n) => !a.has(n)).length + [...a].filter((n) => !b.has(n)).length).toBeGreaterThan(0);
    });
  }
  it('W6c advanced general fitness gets no wall push-up', () => {
    for (const equipment of EQUIP) for (let d = 1; d <= 6; d += 1) {
      expect(`${equipment} ${d}d: ${hit(names('general_fitness', equipment, 'advanced', d), /wall push-?up/i)}`).toBe(`${equipment} ${d}d: none`);
    }
  });
});
