'use strict';

/** Server-side guard rails for daily calorie targets. */

const { ACTIVITY, bmr, rebalance } = require('../public/js/fm-targets');
const { headerLine } = require('../public/js/fm-week-wow');

const MIN_KCAL = 1200;
const MAX_KCAL = 4500;
const MIN_BMI = 18.5;
// With no height on a signed-out screen, a weight under this alone withholds a deficit.
const PREVIEW_MIN_KG = 50;
// Maintenance when the body is not fully known: the same kcal-per-kg estimate the previews use.
const REST_KCAL_PER_KG = 24;
const GENERAL_MAINTENANCE_KCAL = 2000;
const GENERAL_PROTEIN_G = 120;

const RANGE_ERROR = 'Daily calorie target must be between 1,200 and 4,500 kcal.';
const LOW_BMI_NOTE = 'Your weight is below the healthy range for your height, so we have set maintenance instead of a calorie deficit. Please check with your GP before trying to lose weight.';
const DROPPED_GOAL_NOTE = 'That target weight is below the healthy range, so we have not kept it. Please check with your GP before trying to lose weight.';
const LOW_GOAL_NOTE = 'That target weight is below the healthy range, so we have used maintenance instead of a calorie deficit. Please check with your GP before trying to lose weight.';
const NO_HEIGHT_NOTE = 'We cannot check whether a weight is healthy for you without your height.';
const PREVIEW_LOW_NOTE = `${NO_HEIGHT_NOTE} We have used maintenance instead of a calorie deficit. Please check with your GP before trying to lose weight.`;
const MISSING_BODY_NOTE = 'Please add your height and weight before starting a calorie deficit. Until then we have set maintenance.';
const PREVIEW_HEIGHT_ERROR = 'Height must be between 120 and 230 cm (about 3 ft 11 in to 7 ft 6 in).';

function numberOf(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v === 'string' && /^\s*\d+(?:\.\d+)?\s*$/.test(v)) return Number(v);
  return NaN;
}

function inRange(v) {
  const n = numberOf(v);
  return n >= MIN_KCAL && n <= MAX_KCAL;
}

/** null when the value is absent or in range, else the message for a 400. */
function targetError(v) {
  if (v === undefined) return null;
  return inRange(v) ? null : RANGE_ERROR;
}

/** A stored or client-sent target made safe to hand to a model: clamped into range, or null. */
function usableTarget(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(MAX_KCAL, Math.max(MIN_KCAL, Math.round(n)));
}

// Body measurements are read as loosely as Postgres reads them.
function looseNumber(v) {
  if (v === null || v === undefined || typeof v === 'boolean') return NaN;
  const n = Number(Array.isArray(v) ? v[0] : v);
  return Number.isFinite(n) ? n : NaN;
}

function bmiOf(heightCm, weightKg) {
  const h = looseNumber(heightCm);
  const w = looseNumber(weightKg);
  if (!(h >= 100 && h <= 250) || !(w >= 20 && w <= 400)) return null;
  return w / ((h / 100) ** 2);
}

function isLowBmi(heightCm, weightKg) {
  const bmi = bmiOf(heightCm, weightKg);
  return bmi !== null && bmi < MIN_BMI;
}

const DEFICIT_WORDS = new RegExp('\\b(?:'
  + '(?:los[ei]|losing|loose|loosing|drop|dropping|shed|shedding|burn|burning|torch|melt|reduce|reducing|cut|cutting|trim|trimming|shift|shifting|get rid of|lower|decrease|strip) '
  + '(?:(?:off|down|some|more|my|the|this|a|bit|of|lot|few|couple|about|around|least|at|extra|excess|stubborn|body|belly|tummy|stomach|visceral|another|\\d[\\d.]*|kgs?|kilos?|kilograms?|lbs?|pounds?|stone) ){0,6}'
  + '(?:weight|fat|kgs?|kilos?|kilograms?|lbs?|pounds?|stone|belly|flab|bodyfat|body fat)\\b'
  + '|(?:weight|fat|bodyfat) ?(?:loss|reduction|burn\\w*)'
  + '|shred\\w*|slim\\w*|skinn(?:y|ier)|thinner|leaner|lean (?:out|down)|get (?:lean|thin|ripped)|ripped|dieting|deficit'
  + '|(?:on|start|do|begin) a (?:cut|diet)|mini ?cut|weigh less|drop (?:a |two |\\d+ )?(?:dress |clothing )?sizes?'
  + ')\\b');
const NOT_DEFICIT = /\b(?:not|never|no|without|stop|avoid|don'?t|dont|do not)(?: want to| trying to| to)? (?:\w+ ){0,2}?(?:los[ei]|losing|loss|cut\w*|diet\w*|deficit|shred\w*|drop\w*)\b(?: (?:any )?(?:weight|fat))?/g;

function isDeficitGoal(goal) {
  if (typeof goal !== 'string') return false;
  const words = goal.slice(0, 500).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
    .replace(/(\d)([a-z])/g, '$1 $2').replace(/[^a-z0-9.']+/g, ' ').replace(NOT_DEFICIT, ' ').trim();
  if (DEFICIT_WORDS.test(words)) return true;
  const g = words.replace(/\s+/g, '_');
  return /^(?:lose|losing|loss|weight_?loss|fat_?loss|cut|cutting|shred|shredding|slim|slimming|lean_down|deficit|calorie_deficit|diet|reduce)(?:_|$)/.test(g)
    || /(?:^|_)(?:weight_loss|fat_loss|lose_weight|lose_fat)(?:_|$)/.test(g);
}

/** Maintenance kcal from whatever the profile holds. Missing age, sex or activity take middle values. */
function maintenanceKcal(p) {
  const age = looseNumber(p.age);
  const sex = String(p.gender || p.sex || '').trim().toLowerCase();
  const rest = bmr({
    sex: sex === 'male' || sex === 'm' ? 'male' : sex === 'female' || sex === 'f' ? 'female' : 'other',
    age: age >= 16 && age <= 100 ? age : 30,
    heightCm: looseNumber(p.height),
    weightKg: looseNumber(p.weight),
  });
  const factor = activityFactor(p);
  return Math.min(MAX_KCAL, Math.max(MIN_KCAL, Math.round((rest * factor) / 10) * 10));
}

const GUARDED_FIELDS = ['fitnessGoal', 'targetCalories', 'targetProtein', 'targetCarbs', 'targetFat', 'height', 'weight', 'age', 'gender', 'activityLevel'];

/**
 * The change a profile write needs when the merged profile is underweight and asks for a deficit.
 * Returns null, or { fitnessGoal, targetCalories, targetProtein, targetCarbs, targetFat, note }.
 */
function guardProfile(stored, patch) {
  const next = patch || {};
  if (!GUARDED_FIELDS.some((k) => next[k] !== undefined)) return null;
  const merged = { ...(stored || {}) };
  for (const k of GUARDED_FIELDS) if (next[k] !== undefined) merged[k] = next[k];
  if (!isDeficitGoal(merged.fitnessGoal) || !isLowBmi(merged.height, merged.weight)) return null;
  return { ...atMaintenance(merged), note: LOW_BMI_NOTE };
}

function activityFactor(p) {
  const activity = String(p.activityLevel || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(ACTIVITY, activity) ? ACTIVITY[activity] : ACTIVITY.moderate;
}

/** Maintenance for a profile that lacks a usable height or weight. */
function estimatedMaintenance(p) {
  const w = looseNumber(p.weight);
  if (!(w >= 20 && w <= 400)) return { calories: GENERAL_MAINTENANCE_KCAL, protein: GENERAL_PROTEIN_G };
  const kcal = Math.round((w * REST_KCAL_PER_KG * activityFactor(p)) / 10) * 10;
  return { calories: Math.min(MAX_KCAL, Math.max(MIN_KCAL, kcal)), protein: Math.round(w * 1.6) };
}

/**
 * Every profile write goes through here: the BMI guard, and no deficit while height or weight is missing.
 * Readers of saved profiles use guardStoredProfile, which leaves older profiles alone.
 */
function guardProfileWrite(stored, patch) {
  const low = guardProfile(stored, patch);
  if (low) return low;
  const next = patch || {};
  if (!GUARDED_FIELDS.some((k) => next[k] !== undefined)) return null;
  const merged = { ...(stored || {}) };
  for (const k of GUARDED_FIELDS) if (next[k] !== undefined) merged[k] = next[k];
  if (!isDeficitGoal(merged.fitnessGoal) || bmiOf(merged.height, merged.weight) !== null) return null;
  const est = estimatedMaintenance(merged);
  const asked = numberOf(merged.targetCalories);
  const calories = Math.max(est.calories, inRange(asked) ? Math.round(asked) : 0);
  const askedProtein = numberOf(merged.targetProtein);
  const protein = Math.min(askedProtein > 0 ? Math.round(askedProtein) : est.protein, Math.floor((calories * 0.35) / 4));
  const m = rebalance({ calories, protein });
  return { fitnessGoal: 'maintain', targetCalories: m.calories, targetProtein: m.protein, targetCarbs: m.carbs, targetFat: m.fat, note: MISSING_BODY_NOTE };
}

/** The same change for a saved deficit whose goal weight was withheld. */
function guardForGoalWeight(stored, currentKg) {
  if (!stored || !isDeficitGoal(stored.fitnessGoal)) return null;
  const merged = { ...stored, weight: currentKg };
  return bmiOf(merged.height, merged.weight) === null ? null : atMaintenance(merged);
}

function atMaintenance(merged) {
  const asked = numberOf(merged.targetCalories);
  const calories = Math.max(maintenanceKcal(merged), inRange(asked) ? Math.round(asked) : 0);
  const askedProtein = numberOf(merged.targetProtein);
  const protein = Math.min(askedProtein > 0 ? Math.round(askedProtein) : Math.round(looseNumber(merged.weight) * 1.6), Math.floor((calories * 0.35) / 4));
  const m = rebalance({ calories, protein });
  return { fitnessGoal: 'maintain', targetCalories: m.calories, targetProtein: m.protein, targetCarbs: m.carbs, targetFat: m.fat };
}

/** For readers of a profile saved before the guard existed. Returns { profile, note }. */
function guardStoredProfile(profile) {
  if (!profile || typeof profile !== 'object') return { profile, note: null };
  const g = guardProfile(null, { ...profile, fitnessGoal: profile.fitnessGoal || profile.goal });
  if (!g) return { profile, note: null };
  const { note, ...fields } = g;
  return { profile: { ...profile, ...fields, ...(profile.goal ? { goal: 'maintain' } : {}) }, note };
}

/** Meal plan input ({ goal, calories, protein }) with a deficit withheld for an underweight profile. */
function guardPlanInput(input, profile) {
  if (!profile || !isLowBmi(profile.height, profile.weight)) return null;
  const maintenance = maintenanceKcal(profile);
  const deficit = isDeficitGoal(input.goal) || (input.goal !== 'muscle_gain' && input.calories < maintenance * 0.9);
  if (!deficit) return null;
  return {
    goal: 'maintain',
    calories: Math.max(maintenance, input.calories),
    protein: Math.min(input.protein, Math.floor((Math.max(maintenance, input.calories) * 0.35) / 4)),
    note: LOW_BMI_NOTE,
  };
}

/** Meal plan input with no deficit, for a profile whose saved text raised a safety concern. */
function holdPlanInput(input, profile, note) {
  const p = profile || {};
  const maintenance = bmiOf(p.height, p.weight) !== null ? maintenanceKcal(p) : estimatedMaintenance(p).calories;
  const calories = Math.max(maintenance, input.calories);
  return {
    goal: input.goal === 'muscle_gain' ? 'muscle_gain' : 'maintain',
    calories,
    protein: Math.min(input.protein, Math.floor((calories * 0.35) / 4)),
    note,
  };
}

/** True when a lower goal weight would take this person, or keep them, under the BMI floor. */
function withholdsGoalWeight(heightCm, currentKg, goalKg) {
  const now = numberOf(currentKg);
  const goal = numberOf(goalKg);
  if (!(goal < now)) return false;
  return isLowBmi(heightCm, now) || isLowBmi(heightCm, goal);
}

function withPreviewNote(out, note) {
  if (out.day) return { ...out, note: [note, out.note].filter(Boolean).join(' ') };
  return { ...out, notes: [note, ...(Array.isArray(out.notes) ? out.notes : [])] };
}

/**
 * Runs a signed-out preview builder. The first call validates the request as sent.
 * With a height, a deficit toward or from an underweight body is rebuilt at maintenance.
 * Without one, the reply says so and only a weight under PREVIEW_MIN_KG withholds the deficit.
 */
function guardPreview(build, input, heightCm) {
  const out = build(input);
  const t = out.targets;
  const given = heightCm !== undefined && heightCm !== null && heightCm !== '';
  const height = numberOf(heightCm);
  if (given && !(height >= 120 && height <= 230)) {
    const err = new Error(PREVIEW_HEIGHT_ERROR);
    err.status = 400;
    throw err;
  }
  const low = (kg) => (given ? isLowBmi(height, kg) : kg < PREVIEW_MIN_KG);
  const cutting = t.goal === 'lose_weight' || (t.goal !== 'muscle_gain' && t.targetWeightKg < t.weightKg);
  if (!cutting || !(low(t.weightKg) || low(t.targetWeightKg))) {
    if (!given) return withPreviewNote(out, NO_HEIGHT_NOTE);
    return out.day ? { ...out, note: String(out.note || '').replace('Age, sex and height are not on this screen', 'Age and sex are not on this screen') } : out;
  }
  const safe = build({ ...input, goal: 'maintain', targetWeightKg: t.weightKg });
  const note = given ? (low(t.weightKg) ? LOW_BMI_NOTE : LOW_GOAL_NOTE) : PREVIEW_LOW_NOTE;
  const result = { ...safe, deficitWithheld: true };
  if (safe.day) {
    const totals = safe.day.dailyTotals || {};
    result.header = headerLine({
      weightKg: safe.targets.weightKg, goalKg: null, goal: 'maintain',
      calories: totals.calories, protein: totals.protein, meals: Object.keys(safe.day.meals || {}).length,
    });
    result.note = note;
  } else {
    result.notes = [note, ...(Array.isArray(safe.notes) ? safe.notes : [])];
  }
  return result;
}

module.exports = {
  MIN_KCAL, MAX_KCAL, MIN_BMI, RANGE_ERROR, LOW_BMI_NOTE, LOW_GOAL_NOTE, DROPPED_GOAL_NOTE, PREVIEW_LOW_NOTE,
  NO_HEIGHT_NOTE, MISSING_BODY_NOTE, PREVIEW_HEIGHT_ERROR,
  inRange, targetError, usableTarget, bmiOf, isLowBmi, isDeficitGoal, maintenanceKcal,
  guardProfile, guardProfileWrite, guardForGoalWeight, guardStoredProfile, guardPlanInput, holdPlanInput, withholdsGoalWeight, guardPreview,
};
