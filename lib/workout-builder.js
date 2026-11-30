'use strict';

/**
 * Deterministic workout plan for when every AI provider fails.
 * No network and no credit. Exercise names stay food-free.
 * Each goal the Workout Planner offers uses its own exercises.
 * lose_weight and fat_loss share one program. general and general_fitness share one.
 * An unknown goal still gets the full-body program.
 */
const NOTICE = "The AI didn't answer, so this program was built from FitMunch's training template. It didn't use an AI credit.";

const FULL_BODY = [
  ['Full body A', [
    ['Goblet squat', 3, '8-10'],
    ['Push-up or bench press', 3, '8-10'],
    ['Dumbbell row', 3, '10-12'],
    ['Romanian deadlift', 3, '8-10'],
    ['Plank', 3, '30-45 s'],
  ]],
  ['Full body B', [
    ['Split squat', 3, '8-10 each leg'],
    ['Overhead press', 3, '8-10'],
    ['Lat pulldown or band pull-down', 3, '10-12'],
    ['Glute bridge', 3, '10-12'],
    ['Side plank', 3, '20-30 s each side'],
  ]],
  ['Full body C', [
    ['Leg press or step-up', 3, '10-12'],
    ['Incline push-up or dumbbell press', 3, '8-12'],
    ['Seated cable row or band row', 3, '10-12'],
    ['Hip hinge', 3, '10-12'],
    ['Bird dog', 3, '8-10 each side'],
  ]],
];

const TEMPLATES = {
  muscle_gain: {
    planName: (days) => `${days}-day hypertrophy program`,
    lead: 'A hypertrophy program from FitMunch, with compounds first and a little extra volume for growth.',
    days: [
      ['Hypertrophy A', [
        ['Barbell back squat', 4, '6-10'],
        ['Bench press', 4, '6-10'],
        ['Chest-supported row', 3, '8-12'],
        ['Romanian deadlift', 3, '8-10'],
        ['Lateral raise', 3, '12-15'],
      ]],
      ['Hypertrophy B', [
        ['Leg press', 3, '10-12'],
        ['Incline dumbbell press', 3, '8-12'],
        ['Lat pulldown', 3, '8-12'],
        ['Seated leg curl', 3, '10-12'],
        ['Cable fly', 3, '12-15'],
      ]],
      ['Hypertrophy C', [
        ['Walking lunge', 3, '8-10 each leg'],
        ['Dumbbell shoulder press', 3, '8-12'],
        ['Seated cable row', 3, '8-12'],
        ['Hip thrust', 3, '8-12'],
        ['Hammer curl', 3, '10-12'],
      ]],
    ],
  },
  lose_weight: {
    planName: (days) => `${days}-day conditioning program`,
    lead: 'A conditioning program from FitMunch, with shorter rests and bigger movements.',
    days: [
      ['Conditioning A', [
        ['Kettlebell swing', 3, '15-20'],
        ['Jump squat', 3, '12-15'],
        ['Mountain climber', 3, '30-40 s'],
        ['Battle rope wave', 3, '20-30 s'],
        ['Rowing machine', 3, '250 m'],
      ]],
      ['Conditioning B', [
        ['Box step-up', 3, '10-12 each leg'],
        ['Medicine ball slam', 3, '12-15'],
        ['Burpee', 3, '8-12'],
        ['Bike sprint', 3, '20-30 s'],
        ['Jumping jack', 3, '40-50'],
      ]],
      ['Conditioning C', [
        ['Farmer carry', 3, '30-40 m'],
        ['Ski erg', 3, '200 m'],
        ['High knee', 3, '30-40 s'],
        ['Jump lunge', 3, '8-10 each leg'],
        ['Bear crawl', 3, '20-30 m'],
      ]],
    ],
  },
  strength: {
    planName: (days) => `${days}-day heavy lifting program`,
    lead: 'A heavy lifting program from FitMunch, with low reps and longer rests.',
    days: [
      ['Heavy A', [
        ['Competition squat', 5, '3-5'],
        ['Paused bench press', 5, '3-5'],
        ['Conventional deadlift', 5, '3-5'],
        ['Weighted pull-up', 4, '3-6'],
        ['Front squat', 3, '3-5'],
      ]],
      ['Heavy B', [
        ['Close-grip bench press', 4, '3-6'],
        ['Pendlay row', 4, '5-6'],
        ['Pin squat', 4, '3-5'],
        ['Floor press', 3, '3-6'],
        ['Deficit deadlift', 3, '3-5'],
      ]],
      ['Heavy C', [
        ['Push press', 4, '3-5'],
        ['Snatch-grip deadlift', 3, '3-5'],
        ['Safety bar squat', 4, '3-5'],
        ['Weighted dip', 3, '5-8'],
        ['Barbell hip thrust', 3, '5-8'],
      ]],
    ],
  },
  general_fitness: {
    planName: (days) => `${days}-day everyday program`,
    lead: 'An everyday program from FitMunch, mixing easy cardio with simple strength.',
    days: [
      ['Everyday A', [
        ['Brisk incline walk', 1, '10-15 min'],
        ['Bodyweight squat', 3, '10-15'],
        ['Wall push-up', 3, '8-12'],
        ['Band pull-apart', 3, '12-15'],
        ['Dead bug', 3, '6-8 each side'],
      ]],
      ['Everyday B', [
        ['Stationary cycle', 1, '10-15 min'],
        ['Step-up', 3, '8-12 each leg'],
        ['Arm circle', 2, '15-20'],
        ['Glute bridge march', 3, '8-10 each side'],
        ['Bird dog hold', 3, '20-30 s each side'],
      ]],
      ['Everyday C', [
        ['Easy jog', 1, '8-12 min'],
        ['Calf raise', 3, '12-15'],
        ['Side-lying leg lift', 3, '10-12 each side'],
        ['Standing march', 2, '30-40'],
        ['Tall kneeling chop', 3, '8-10 each side'],
      ]],
    ],
  },
};

const GOAL_ALIAS = {
  fat_loss: 'lose_weight',
  lose_fat: 'lose_weight',
  weight_loss: 'lose_weight',
  general: 'general_fitness',
  fitness: 'general_fitness',
};

function templateFor(goal) {
  if (goal == null) return null;
  const key = String(goal).trim().toLowerCase();
  if (!key) return null;
  return TEMPLATES[GOAL_ALIAS[key] || key] || null;
}

function buildWorkoutPlan({ goal, level, daysPerWeek, equipment, sessionMinutes } = {}) {
  const days = Math.min(Math.max(parseInt(daysPerWeek, 10) || 3, 1), 7);
  const lvl = ['beginner', 'intermediate', 'advanced'].includes(level) ? level : 'intermediate';
  const template = templateFor(goal);
  const blocks = template ? template.days : FULL_BODY;
  const workouts = [];
  for (let d = 1; d <= days; d += 1) {
    const [name, list] = blocks[(d - 1) % blocks.length];
    list.forEach(([exercise, sets, reps], i) => {
      workouts.push({
        day: d,
        name: exercise,
        sets: lvl === 'beginner' ? Math.max(2, sets - 1) : sets,
        reps,
        rest: lvl === 'advanced' ? 120 : 90,
        notes: i === 0 ? `${name}: warm up for 5 to 10 minutes first.` : '',
      });
    });
  }
  const bits = [template ? template.lead : 'A balanced full-body program from FitMunch.'];
  if (goal) bits.push(`Goal: ${String(goal).replace(/_/g, ' ')}.`);
  if (equipment) bits.push(`Equipment: ${equipment}.`);
  if (Number(sessionMinutes) > 0) bits.push(`About ${Math.round(Number(sessionMinutes))} minutes a session.`);
  bits.push('Add a little weight or a rep each week while your form stays solid.');
  return {
    plan: {
      planName: template ? template.planName(days) : `${days}-day full body program`,
      summary: bits.join(' '),
      level: lvl,
      frequency: days,
      workouts,
    },
    notice: NOTICE,
    source: 'builder',
  };
}

module.exports = { buildWorkoutPlan, NOTICE };
