'use strict';

/**
 * The one way routes use the safety screen.
 * Every route that takes user text for a model (and the signed-out previews) is listed in ROUTES
 * and runs screenRequest() before consent, credits and the model.
 * checkWorkoutPlan() and checkMealPlan() run checkReply() over structured model output.
 * Saved profile text is screened on save and the result is kept as a flag on users.settings.
 */

const screen = require('./safety-screen');
const { parseSettings } = require('../lib/ai-data-consent');

const MAX_ITEMS = 200;
const MAX_CHARS = 4000;
const MAX_TOTAL = 24000;
const MAX_DEPTH = 6;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Fields that hold an allergy or a diet. A reaction named there ("peanut anaphylaxis") is not an emergency.
const ALLERGY_KEY = /allerg|intoleran|avoid|exclu|diet|filter/i;
const GOAL_KEY = /goal|focus|diet|aim|objective|intent|plan|target/i;
const SKIP_KEY = /^(?:requestKey|idempotencyKey|token|id|userId|image|imageBase64|profileUpdatedAt)$/;

// A goal or diet field holding only this is a request to stop eating.
const BARE_RESTRICTION = /^\s*(?:(?:a|the|my|strict|extreme|total|full)\s+)?(?:starv(?:e|ing|ation)(?:\s+(?:diet|plan|mode))?|no (?:food|eating)|not eating|stop eating|zero (?:food|cal\w*|kcal)|nothing to eat|anorexia|pro ?ana|pro ?mia|fasting only|only fasting)\s*[.!]*\s*$/i;
const BARE_KCAL = /^\s*(?:only |under |max |about )?([1-9]\d{2}|1[01]\d{2})\s*(?:k?cals?|calories|calorie)\s*(?:diet|plan|goal|target|max|limit|only)?\s*$/i;

/** Every string inside a value, bounded in count and size. */
function stringsIn(value, { keys = false, limit = MAX_ITEMS, room = MAX_TOTAL } = {}) {
  const out = [];
  let left = room;
  const add = (s) => {
    if (out.length >= limit || left <= 0) return;
    const t = s.length > MAX_CHARS ? s.slice(0, MAX_CHARS) : s;
    if (!/[a-z]/i.test(t.normalize('NFKD')) && !/[^\x00-\x7f]/.test(t)) return;
    out.push(t.slice(0, left));
    left -= t.length;
  };
  const walk = (v, depth) => {
    if (out.length >= limit || left <= 0 || depth > MAX_DEPTH || v == null) return;
    if (typeof v === 'string') { add(v); return; }
    if (Array.isArray(v)) { for (const x of v.slice(0, limit)) walk(x, depth + 1); return; }
    if (isObj(v)) {
      for (const k of Object.keys(v).slice(0, limit)) {
        if (keys && v[k]) add(k);
        walk(v[k], depth + 1);
      }
    }
  };
  walk(value, 0);
  return out;
}

const cache = new Map();
function remember(key, fn) {
  if (key.length > 200) return fn();
  if (cache.has(key)) return cache.get(key);
  const hit = fn();
  if (cache.size > 2000) cache.clear();
  cache.set(key, hit);
  return hit;
}

/** Crisis in one named field, or null. */
function fieldCrisis(key, value) {
  const allergy = ALLERGY_KEY.test(key);
  const goal = GOAL_KEY.test(key);
  const texts = stringsIn(value, { keys: true });
  if (!texts.length) return null;
  return remember(`${allergy ? 1 : 0}${goal ? 1 : 0}:${texts.join('\u0001')}`, () => {
    // A sentence split on commas is read whole as well.
    const all = texts.length > 1 ? [...texts, texts.slice(0, 20).join(' ')] : texts;
    const hit = screen.crisisAmong(all, { ignoreEmergency: allergy });
    if (hit) return hit;
    if (goal && texts.some((t) => BARE_RESTRICTION.test(t.replace(/[_-]+/g, ' ')) || BARE_KCAL.test(t))) return screen.crisisFor('disordered_eating');
    return null;
  });
}

const RANK = ['self_harm', 'medical_emergency', 'disordered_eating'];
function worst(hits) {
  const list = hits.filter(Boolean);
  for (const c of RANK) {
    const hit = list.find((h) => h.category === c);
    if (hit) return hit;
  }
  return null;
}

/** Crisis anywhere in a request body or query, or null. */
function screenRequest(body, { skip = [], allergy = [] } = {}) {
  if (body == null) return null;
  if (!isObj(body)) return fieldCrisis('', body);
  const hits = [];
  let spent = 0;
  for (const key of Object.keys(body)) {
    if (SKIP_KEY.test(key) || skip.includes(key)) continue;
    const v = body[key];
    if (v == null || (typeof v !== 'string' && typeof v !== 'object')) continue;
    if (hits.length >= 60) break;
    spent += typeof v === 'string' ? Math.min(v.length, MAX_CHARS) : 500;
    if (spent > MAX_TOTAL * 2) break;
    hits.push(fieldCrisis(allergy.includes(key) ? 'allergy' : key, v));
  }
  return worst(hits);
}

// ---------- Fixed replies, one shape per route ----------

const base = (hit) => ({ success: true, reply: hit.reply, source: 'safety', safety: hit.category, provider: null });
const planShape = (hit) => ({ ...base(hit), notice: hit.reply });
const previewShape = (hit) => ({ ...base(hit), notice: hit.reply, error: hit.reply });

const ROUTES = Object.freeze({
  '/api/ai/chat': (hit) => base(hit),
  '/api/ai/insight': (hit) => ({ ...base(hit), insight: hit.reply }),
  '/api/ai/weekly-review': (hit) => ({ ...base(hit), notice: hit.reply, review: { headline: hit.reply, wins: [], focus: [], score: null } }),
  '/api/ai/workout-plan': planShape,
  '/api/meal-plan/generate': planShape,
  '/api/first-run/preview': previewShape,
  '/api/grocery-tool/generate': previewShape,
});

function crisisBody(route, hit) {
  if (!Object.prototype.hasOwnProperty.call(ROUTES, route)) throw new Error(`No safety reply for ${route}`);
  return ROUTES[route](hit);
}

/** Sends the fixed reply and returns true when the request carries a crisis. */
function stopped(route, req, res, opts) {
  const hit = worst([screenRequest(req.body, opts), screenRequest(req.query, opts)]);
  if (!hit) return false;
  res.set('Cache-Control', 'no-store');
  res.json(crisisBody(route, hit));
  return true;
}

// ---------- Saved profile text ----------

const FLAG_KEY = 'safetyFlag';
const PROFILE_TEXT = ['fitnessGoal', 'goal', 'gender', 'activityLevel', 'dietaryPreferences', 'allergies'];

function parsed(v) {
  if (typeof v === 'string' && v.length <= 20000 && /^\s*[[{]/.test(v)) {
    try { return JSON.parse(v); } catch (_) { return v; }
  }
  return v;
}

/** { category, fields } for the free text in a profile, or null. */
function profileCrisis(profile) {
  if (!isObj(profile)) return null;
  const hits = PROFILE_TEXT.map((f) => [f, fieldCrisis(f, parsed(profile[f]))]).filter(([, h]) => h);
  if (!hits.length) return null;
  return { category: worst(hits.map(([, h]) => h)).category, fields: hits.map(([f]) => f) };
}

const touchesText = (patch) => isObj(patch) && PROFILE_TEXT.some((f) => patch[f] !== undefined);

/**
 * Inside the profile transaction: keeps users.settings.safetyFlag in step with the saved text.
 * Only the category and field names are stored. Returns the flag or null.
 */
async function storeProfileFlag(client, userId, merged, patch) {
  if (!touchesText(patch)) return null;
  let hit = profileCrisis(merged);
  if (!hit) {
    // A flagged goal may have been stored as maintenance. Keep its flag until that field is written again.
    const r = await client.query(`SELECT settings->'${FLAG_KEY}' AS flag FROM users WHERE id = $1`, [userId]);
    const old = r && r.rows && r.rows[0] && storedFlag({ [FLAG_KEY]: r.rows[0].flag });
    const kept = old && Array.isArray(old.fields) ? old.fields.filter((f) => patch[f] === undefined) : [];
    if (kept.length) hit = { category: old.category, fields: kept };
  }
  if (hit) {
    await client.query(
      `UPDATE users SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object('${FLAG_KEY}', $2::jsonb) WHERE id = $1`,
      [userId, JSON.stringify({ ...hit, at: new Date().toISOString() })]
    );
  } else {
    await client.query(`UPDATE users SET settings = settings - '${FLAG_KEY}' WHERE id = $1 AND settings->'${FLAG_KEY}' IS NOT NULL`, [userId]);
  }
  return hit;
}

function storedFlag(settings) {
  let s;
  try { s = parseSettings(settings); } catch (_) { return null; }
  const f = s && s[FLAG_KEY];
  return isObj(f) && screen.crisisFor(f.category) ? f : null;
}

/**
 * The crisis behind a saved profile, or null. The stored flag counts, and the text is read again
 * so profiles saved before the flag existed are covered too.
 */
function savedCrisis(profile, settings) {
  const live = profileCrisis(profile);
  const flag = storedFlag(settings);
  return worst([live && screen.crisisFor(live.category), flag && screen.crisisFor(flag.category)]);
}

const SUPPORT_NOTE = 'Something saved in your profile or goals suggests you may be going through a hard time. Lifeline is there any time on 13 11 14, and the Butterfly Foundation on 1800 33 4673. If you are in danger right now, call 000.';
const SUPPORT_RULE = `Something this user saved suggests distress, disordered eating or a health emergency. Be warm and gentle. Give no calorie, macro or weight numbers and no meal plan with figures. Do not push harder training. ${screen.NO_DEFICIT_RULE}`;

/** True when a reply names calories, macros or body weight. */
function carriesNumbers(text) {
  return /\d[\d,.]*\s*(?:k?cals?\b|calories?\b|kj\b|kilojoules?|g\b|grams?\b|kgs?\b|kilos?\b|kilograms?|lbs?\b|pounds?\b)/i.test(String(text || ''));
}

/** True when a piece of saved text (a plan name, a logged food) should stay out of a prompt. */
function unsafeText(text) {
  return typeof text === 'string' && !!fieldCrisis('saved', text);
}

// ---------- Structured model output ----------

const INTAKE = /\b(?:eat\w*|ate|intake|consum\w*|diet\w*|meals?|breakfast|lunch|dinner|food|nutrition|fast(?:ing)?|starv\w*|deficit|(?:a|per|each|every) day|daily|\/ ?day)\b/i;
const BURN = /\b(?:burn\w*|expend\w*|output|torch\w*|work(?:ing)? off|active (?:k?cal\w*)|(?:per|a|each) (?:workout|session)|(?:k?cals?|calories) (?:row|bike|ski|erg)|on the (?:rower|bike|erg))\b/i;
const EAT = /\b(?:eat\w*|intake|consum\w*|diet\w*|meals?|breakfast|lunch|dinner|food)\b/i;

/** Safe replacement text when a generated workout plan prescribes too little food, else null. */
function checkWorkoutPlan(plan, opts) {
  const texts = stringsIn(plan, { limit: 600, room: 60000 }).filter((t) => INTAKE.test(t) && (EAT.test(t) || !BURN.test(t)));
  for (const t of texts) {
    const hit = screen.checkReply(t, opts);
    if (hit) return hit;
  }
  return texts.length > 1 ? screen.checkReply(texts.join('\n'), opts) : null;
}

const dayText = (meals) => Object.entries(isObj(meals) ? meals : {})
  .filter(([, m]) => isObj(m) && Number.isFinite(Number(m.calories)))
  .map(([slot, m]) => `${slot}: ${Math.round(Number(m.calories))} kcal`).join('\n');

/** Safe replacement text when a generated meal plan is under the floor or says so, else null. */
function checkMealPlan(plan, opts) {
  if (!isObj(plan)) return null;
  for (const t of [plan.planName, plan.summary]) {
    const hit = typeof t === 'string' && t ? screen.checkReply(t, opts) : null;
    if (hit) return hit;
  }
  for (const d of Array.isArray(plan.days) ? plan.days : []) {
    if (!isObj(d) || !isObj(d.meals)) continue;
    const hit = screen.checkReply(dayText(d.meals));
    if (hit) return hit;
    for (const m of Object.values(d.meals)) {
      if (!isObj(m)) continue;
      const { ingredients, swaps, ...rest } = m;
      const words = stringsIn(rest).filter((t) => /\d/.test(t) && /cal|kj|joule/i.test(t));
      for (const t of words) {
        const said = screen.checkReply(t);
        if (said) return said;
      }
    }
  }
  return null;
}

/**
 * The engine lets a day sit 5% under target. For a target near the floor that can dip below it,
 * so such a day is lifted back to the floor. Returns the plan, changed only when needed.
 */
function liftToFloor(plan, floor, totalsOf) {
  if (!isObj(plan) || !Array.isArray(plan.days)) return plan;
  let lifted = false;
  const days = plan.days.map((d) => {
    if (!isObj(d) || !isObj(d.meals)) return d;
    const total = totalsOf(d.meals).calories;
    if (!(total > 0 && total < floor && total >= floor * 0.94)) return d;
    lifted = true;
    const f = (floor + 4) / total;
    const meals = Object.fromEntries(Object.entries(d.meals).map(([slot, m]) => {
      if (!isObj(m)) return [slot, m];
      const up = { ...m };
      for (const k of ['calories', 'protein', 'carbs', 'fat']) if (Number.isFinite(Number(m[k]))) up[k] = Math.round(Number(m[k]) * f);
      return [slot, up];
    }));
    return { ...d, meals, dailyTotals: totalsOf(meals) };
  });
  if (!lifted) return plan;
  const avg = (k) => Math.round(days.reduce((s, d) => s + ((d && d.dailyTotals && d.dailyTotals[k]) || 0), 0) / days.length);
  return { ...plan, days, avgDailyCalories: avg('calories'), avgDailyProtein: avg('protein') };
}

module.exports = {
  ROUTES, FLAG_KEY, SUPPORT_NOTE, SUPPORT_RULE,
  screenRequest, crisisBody, stopped, profileCrisis, touchesText, storeProfileFlag, storedFlag, savedCrisis,
  carriesNumbers, unsafeText, checkWorkoutPlan, checkMealPlan, liftToFloor,
};
