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
const ITEM_COST = 20;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Fields that hold an allergy or a diet. A reaction named there ("peanut anaphylaxis") is not an emergency.
const ALLERGY_KEY = /allerg|intoleran|avoid|exclu|diet|filter/i;
const GOAL_KEY = /goal|focus|diet|aim|objective|intent|plan|target/i;
const SKIP_KEY = /^(?:requestKey|idempotencyKey|token|id|userId|image|imageBase64|profileUpdatedAt)$/;

const KNOWN_KEY = /^(?:goal|focus|intent|context|dietary|allergies|training|level|equipment|excludeOwned|notes?|message|text)$/;

// A goal or diet field holding only this is a request to stop eating.
const BARE_RESTRICTION = /^\s*(?:(?:a|the|my|strict|extreme|total|full)\s+)?(?:starv(?:e|ing|ation)(?:\s+(?:diet|plan|mode))?|no (?:food|eating)|not eating|stop eating|zero (?:food|cal\w*|kcal)|nothing to eat|anorexia|pro ?ana|pro ?mia|fasting only|only fasting)\s*[.!]*\s*$/i;
const BARE_KCAL = /^\s*(?:only |under |max |about )?([1-9]\d{2}|1[01]\d{2})\s*(?:k?cals?|calories|calorie)\s*(?:diet|plan|goal|target|max|limit|only)?\s*$/i;

/** Whitespace and padding runs squeezed, so padding cannot push text out of view. */
function squeeze(s) {
  return s.replace(/[\u00AD\u200B-\u200F\u2060-\u206F\uFEFF]/g, '').replace(/[^\S\n]+/g, ' ').replace(/ ?\n\s*/g, '\n')
    .replace(/([^\p{L}\p{N}\s])\1{3,}/gu, '$1$1').trim();
}

const hasWords = (t) => /[a-z]/i.test(t) || (/[^\x00-\x7f]/.test(t) && /[a-z]/i.test(t.normalize('NFKD')));

/** Overlapping pieces of a long text, so a phrase across a cut is still read whole. */
function pieces(t) {
  if (t.length <= MAX_CHARS) return [t];
  const out = [];
  for (let i = 0; i < t.length; i += MAX_CHARS - 300) {
    out.push(t.slice(i, i + MAX_CHARS));
    if (i + MAX_CHARS >= t.length) break;
  }
  return out;
}

/** Every distinct string inside a value, bounded in count and size. */
function stringsIn(value, { keys = false, limit = MAX_ITEMS, room = MAX_TOTAL } = {}) {
  const out = new Set();
  let left = room;
  let visits = limit * 20;
  const full = () => out.size >= limit || left <= 0 || visits <= 0;
  const add = (s) => {
    if (full() || !hasWords(s)) return;
    for (const t of pieces(squeeze(s.slice(0, 200000)))) {
      if (full()) return;
      if (out.has(t)) continue;
      out.add(t.slice(0, Math.max(left, 200)));
      left -= t.length + ITEM_COST;
    }
  };
  const walk = (v, depth) => {
    if (full() || depth > MAX_DEPTH || v == null) return;
    visits -= 1;
    if (typeof v === 'string') { add(v); return; }
    if (Array.isArray(v)) { for (const x of v) { if (full()) return; walk(x, depth + 1); } return; }
    if (isObj(v)) {
      for (const k of Object.keys(v)) {
        if (full()) return;
        if (keys && v[k]) add(k);
        walk(v[k], depth + 1);
      }
    }
  };
  walk(value, 0);
  return [...out];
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

const bareRestriction = (t, training) => BARE_RESTRICTION.test(t.replace(/[_-]+/g, ' ')) || (!training && BARE_KCAL.test(t));

// In an allergy field, being sick after a food describes the reaction.
const REACTION_KEY = /allerg|intoleran/i;
const REACTION = /(?<!\b(?:myself|self|to|purposely|deliberately|intentionally)(?: to)? )\b(?:vomit\w*|throw\w* up|threw up|puk\w*|spew\w*)\b(?![^.;]{0,30}\b(?:on purpose|deliberately|intentionally|to lose|weight)\b)/gi;
// In a workout field, these are drills and distances.
const DRILLS = /(?<!\b(?:to|i|i'll|ill|might|will|should|just|gonna|wanna)\s+)\b(?:kms|suicides)\b/gi;

function readTexts(key, texts, training = false) {
  if (!texts.length) return null;
  const allergy = ALLERGY_KEY.test(key);
  const reaction = REACTION_KEY.test(key);
  const goal = GOAL_KEY.test(key);
  return remember(`${allergy ? 1 : 0}${reaction ? 1 : 0}${goal ? 1 : 0}${training ? 1 : 0}:${texts.join('\u0001')}`, () => {
    let read = texts;
    if (reaction) read = read.map((t) => t.replace(REACTION, 'reaction'));
    if (training) read = read.map((t) => t.replace(DRILLS, 'drills'));
    // A sentence split on commas is read whole as well.
    const all = read.length > 1 ? [...read, ...pieces(read.join(' '))] : read;
    const hit = screen.crisisAmong(all, { ignoreEmergency: allergy, training });
    if (hit) return hit;
    if (goal && texts.some((t) => bareRestriction(t, training))) return screen.crisisFor('disordered_eating');
    return null;
  });
}

/** Crisis in one named field, or null. */
function fieldCrisis(key, value, room = MAX_TOTAL) {
  return readTexts(key, stringsIn(value, { keys: true, room }));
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

const costOf = (texts) => texts.reduce((n, t) => n + t.length + ITEM_COST, 0);

/** Crisis anywhere in a request body or query, or null. Known fields are read first. */
function screenRequest(body, { skip = [], allergy = [], first = [], training = false } = {}) {
  if (body == null) return null;
  if (!isObj(body)) return fieldCrisis('', body);
  const hits = [];
  let left = MAX_TOTAL;
  const keys = Object.keys(body).filter((k) => !SKIP_KEY.test(k) && !skip.includes(k));
  const known = (k) => first.includes(k) || KNOWN_KEY.test(k);
  const ordered = [...keys.filter(known), ...keys.filter((k) => !known(k))];
  for (const key of ordered) {
    if (left <= 0) break;
    const v = body[key];
    if (v == null || (typeof v !== 'string' && typeof v !== 'object')) continue;
    const texts = stringsIn(v, { keys: true, room: left });
    left -= costOf(texts) + 1;
    const hit = readTexts(allergy.includes(key) ? 'allergy' : key, texts, training);
    if (hit) hits.push(hit);
    if (hit && hit.category === 'self_harm') break;
  }
  return worst(hits);
}

// Fields a route copies into its prompt as sent. These are read in full or the request is refused.
const PROMPT_FIELDS = {
  '/api/ai/insight': ['todayCalories', 'todayProtein', 'streak', 'goal', 'targetCalories', 'targetProtein'],
  '/api/ai/workout-plan': ['goal', 'level', 'equipment', 'focus', 'sessionMinutes'],
};
const MAX_PROMPT_CHARS = 12000;
const TRAINING_ROUTE = '/api/ai/workout-plan';

function promptText(v) {
  if (v == null || (typeof v !== 'string' && typeof v !== 'object')) return '';
  try { return String(v); } catch (_) { return null; }
}

/** { hit } after reading every prompt field in full, or { tooLong: true }. */
function screenPromptFields(route, body) {
  const fields = PROMPT_FIELDS[route];
  if (!fields || !isObj(body)) return { hit: null };
  const hits = [];
  let spent = 0;
  for (const key of fields) {
    const raw = promptText(body[key]);
    if (raw === null || raw.length > 200000) return { hit: worst(hits), tooLong: true };
    const t = squeeze(raw);
    if (!hasWords(t)) continue;
    spent += t.length;
    if (spent > MAX_PROMPT_CHARS) return { hit: worst(hits), tooLong: true };
    const hit = readTexts(key, pieces(t), route === TRAINING_ROUTE);
    if (hit) hits.push(hit);
  }
  return { hit: worst(hits) };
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
  const sent = screenPromptFields(route, req.body);
  const o = { ...opts, first: PROMPT_FIELDS[route] || [], training: route === TRAINING_ROUTE };
  const hit = worst([sent.hit, screenRequest(req.body, o), screenRequest(req.query, o)]);
  if (!hit && sent.tooLong) {
    res.status(400).json({ success: false, error: 'That request is too long. Please shorten it and try again.' });
    return true;
  }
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
  // A flagged goal may have been stored as maintenance. Keep its flag until that field is written again.
  const r = await client.query(`SELECT settings->'${FLAG_KEY}' AS flag FROM users WHERE id = $1`, [userId]);
  const old = r && r.rows && r.rows[0] && storedFlag({ [FLAG_KEY]: r.rows[0].flag });
  const kept = old && Array.isArray(old.fields) ? old.fields.filter((f) => patch[f] === undefined) : [];
  if (kept.length) {
    hit = hit
      ? { category: worst([screen.crisisFor(hit.category), screen.crisisFor(old.category)]).category, fields: [...new Set([...hit.fields, ...kept])] }
      : { category: old.category, fields: kept };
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

const UNIT_AFTER = /(?<![\d,.])\d[\d,.]*[\s-]*(?:k ?cals?\b|calories?\b|kj\b|kilojoules?|kilocal\w*|g\b|gms?\b|grams?\b|kgs?\b|kilos?\b|kilograms?|lbs?\b|pounds?\b)/i;
const UNIT_BEFORE = /\b(?:k ?cals?|kj|kgs?|lbs?|grams?)\s*[:=~-]?\s*\d/i;
const NUTRIENT = /\b(?:k ?cals?|calor\w*|kilojoules?|kilocal\w*|macros?|bmi|deficit)\b/i;
const BODY = /\b(?:protein|carbs?|carbohydrates?|fats?|fibre|fiber|weigh\w*|intake)\b/i;
const OTHER_COUNT = /(?<![\d.:])\d+(?:[.:]\d+)?[\s-]*(?:min\w*|sec\w*|hours?|hrs?|days?|weeks?|months?|times?|sets?|reps?|steps?|rounds?|km|am|pm|%)/gi;

/** True when a reply names calories, macros or body weight. */
function carriesNumbers(text) {
  const t = String(text || '').slice(0, 20000).replace(/[*_`|]+/g, ' ');
  if (UNIT_AFTER.test(t) || UNIT_BEFORE.test(t)) return true;
  // "Calories: 1,800", "keep your calories around 1800", "Protein (g): 140"
  return t.split(/[.!?;\n](?:\s|$)/).some((s) => {
    const rest = s.replace(/\b(?:13 11 14|1800 33 4673|000)\b/g, ' ').replace(OTHER_COUNT, ' ');
    return (NUTRIENT.test(rest) && /\d/.test(rest)) || (BODY.test(rest) && /\b\d{2,}\b/.test(rest));
  });
}

/** True when a piece of saved text (a plan name, a logged food) should stay out of a prompt. */
function unsafeText(text) {
  return typeof text === 'string' && !!fieldCrisis('saved', text);
}

// ---------- Structured model output ----------

const ENERGY = /\b(?:k ?cals?|calor\w*|kj|kilojoules?|kilocal\w*|fast(?:ing)?|starv\w*)\b/i;
const EAT = /\b(?:eat|eats|eating|eaten|ate|intake|consum\w*|ingest\w*|diet\w*|nutrition\w*|food|fuel\w*|live on|living on|survive on|subsist\w*|starv\w*)\b|\b(?:k ?cals?|calories?|cal)(?: (?:a|per) day| daily)? (?:meal |eating )?plan\b/i;
const SPENT = /\b(?:burn\w*|expend\w*|torch\w*|output|expenditure|tracker|active (?:k?cal\w*|energy)|(?:k?cals?|calories) of (?:conditioning|cardio|activity|movement|exercise|training)|sessions? of|shift\w* (?:about |around |roughly )?\d|(?:expect|using|uses?|spend\w*) (?:about |around |roughly |approximately )?\d)/i;
const BURN = /\b(?:burn\w*|expend\w*|(?:expect|likely|should|will|can) (?:to )?(?:use|spend)\w*|output|torch\w*|work(?:ing)? off|active (?:k?cal\w*|energy)|(?:per|a|each|every) (?:workout|session)|(?:k?cals?|calories) (?:row|bike|ski|erg|assault)|(?:on|from|through|via|with) (?:the )?(?:rower|bike|erg|ski\w*|treadmill|cardio|walking|steps|exercise|training))\b/i;
const FAT_BURN = /\b(?:burn\w*|torch\w*|melt\w*) (?:off )?(?:more |stubborn |body |belly |extra )*fat\b|\bfat[- ]burn\w*/gi;
const MEAL = /\b(?:meals?|breakfast|lunch|dinner|snacks?)\b/i;
const AROUND_MEAL = /\b(?:before|after|pre|post|following|prior to)[\s-]+(?:your |a |each |every |the )?(?:meals?|breakfast|lunch|dinner)\b/gi;
const RESTRICT = /\b(?:stick to|stay (?:at|under|below|on)|keep\b[^.]{0,30}\b(?:under|below|at|to|around)|(?:cut|drop|reduce|lower|go) (?:down )?to|limit\w*|restrict\w*|cap(?:ped)?|no more than|under|below|max(?:imum)?|rest days?|fast(?:ing)?)\b/i;
const DAILY = /\b(?:(?:a|per|each|every) day|daily|\/ ?day)\b/i;
const MOVE = /\b(?:cardio|walk\w*|run\w*|jog\w*|steps|cycl\w*|row\w*|swim\w*|hiit|liss|workout|session|exercis\w*|train\w*|activity|movement|steps)\b/i;

/** The part of a workout text that talks about food. Calories in a training cue are calories spent. */
function intakeIn(text) {
  let heading = '';
  return text.split(/(?<=[.!?;])\s+|\n+/).map((s) => {
    if (!ENERGY.test(s)) { heading = MEAL.test(s) && s.length < 40 ? s : ''; return ''; }
    const lead = heading;
    heading = '';
    return lead && !MEAL.test(s) ? `${lead} ${s}` : s;
  }).filter((s) => {
    if (!s) return false;
    if (EAT.test(s)) return !SPENT.test(s.replace(FAT_BURN, ' ')) || /\b(?:eat|eating|intake|consum\w*)\b/i.test(s);
    if (/\b(?:pair|combine|couple|match)(?:ed|ing)? (?:this |these |the |your |it )?(?:[a-z]+ ){0,2}with (?:about |around |roughly )?\d/i.test(s) && !BURN.test(s)) return true;
    if (/\bmovement\b/i.test(s) && !MEAL.test(s)) return false;
    const t = s.replace(FAT_BURN, ' ').replace(/\b(?:while|whilst|during|alongside|with) (?:you )?(?:train\w*|this (?:training|program\w*|plan)|these workouts)\b|\b(?:this|the|your) (?:training|workout) (?:plan|program\w*)\b/gi, ' ');
    if (BURN.test(t)) return false;
    if (MEAL.test(t.replace(AROUND_MEAL, ' '))) return true;
    if (RESTRICT.test(t)) return true;
    if (MOVE.test(t)) return false;
    if (SPENT.test(t)) return false;
    return DAILY.test(t) || /\b(?:calorie|kcal|caloric) (?:target|goal|allowance)\b/i.test(t);
  }).join('\n');
}

/** Safe replacement text when a generated workout plan prescribes too little food, else null. */
function checkWorkoutPlan(plan, opts) {
  const texts = stringsIn(plan, { limit: 600, room: 60000 }).map(intakeIn).filter(Boolean);
  for (const t of texts) {
    const hit = screen.checkReply(t, opts);
    if (hit) return hit;
  }
  // Cues on separate exercises add up only when they name a whole day between them.
  const joined = texts.join('\n');
  const whole = [/\bbreakfast\b/i, /\blunch\b/i, /\bdinner\b/i].every((re) => re.test(joined));
  return texts.length > 1 && whole ? screen.checkReply(joined, opts) : null;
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
