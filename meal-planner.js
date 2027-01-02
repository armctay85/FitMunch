'use strict';
/**
 * FitMunch AI Meal Planner
 * POST /api/meal-plan/generate — AI-generated 7-day plan
 * POST /api/meal-plan/shopping  — consolidated shopping list, grouped by aisle
 */

const express = require('express');
const jwt     = require('jsonwebtoken');
const aiClient = require('./lib/meal-plan-ai');
const aiUsage  = require('./lib/ai-usage');
const { sendApiError } = require('./lib/public-error');
const planEngine = require('./lib/meal-plan-engine');
const mealSafety = require('./lib/meal-safety');
const dietGuard = require('./lib/diet-guard');
const mealJob = require('./lib/meal-plan-job');
const { shoppingAisle } = require('./lib/grocery-aisle');
const targetGuard = require('./server/target-guard');
const safetyGate = require('./server/safety-gate');
const router  = express.Router();

async function userTier(userId) {
  try {
    const { getUserById, effectiveTier } = require('./server/storage.js');
    const user = await getUserById(userId);
    return effectiveTier(user);
  } catch { return 'free'; }
}

// ── AUTH GUARD ────────────────────────────────────────────────────────────────
function requireAuth(req, res, next) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return res.status(401).json({ success: false, error: 'Unauthorised' });
  try { req.user = require('./lib/session-token').verifySessionToken(h.slice(7), process.env.JWT_SECRET || 'fitmunch-secret-key-change-in-production'); next(); }
  catch { return res.status(401).json({ success: false, error: 'Invalid or expired token' }); }
}

// ── AISLES (grouping only; no prices) ────────────────────────────────────────
const AISLE_WORDS = [
  ['Meat & Seafood', ['chicken', 'beef', 'mince', 'lamb', 'pork', 'turkey', 'salmon', 'tuna', 'barramundi', 'fish', 'prawn']],
  ['Produce', ['banana', 'apple', 'berr', 'berry', 'broccoli', 'spinach', 'salad', 'capsicum', 'zucchini', 'tomato', 'onion', 'garlic', 'avocado', 'cucumber', 'carrot', 'potato', 'corn', 'kale', 'mango', 'orange', 'lettuce', 'eggplant', 'kiwi', 'kiwifruit']],
  ['Dairy & Eggs', ['egg', 'yoghurt', 'yogurt', 'milk', 'buttermilk', 'cheese', 'ricotta', 'butter', 'cream']],
  ['Bakery', ['bread', 'wrap', 'roll', 'bagel']],
  ['Frozen', ['frozen']],
  ['Supplements', ['whey', 'protein powder', 'protein bar']],
  ['Pantry', ['oats', 'rice', 'pasta', 'quinoa', 'oil', 'peanut', 'almond', 'honey', 'sauce', 'herb', 'chia', 'tuna', 'cakes']],
];
const AISLE_ORDER = ['Meat & Seafood','Produce','Dairy & Eggs','Pantry','Bakery','Frozen','Supplements','Other'];
const AISLE_ICONS = { 'Meat & Seafood':'🥩','Produce':'🥦','Dairy & Eggs':'🥚','Pantry':'🫙','Bakery':'🍞','Frozen':'🧊','Supplements':'💊','Other':'📦' };

function aisleFor(name) {
  const special = shoppingAisle(name);
  if (special) return special;
  const n = String(name || '').toLowerCase();
  // Whole words, so "egg" does not match eggplant. "berr" stays a stem inside berry and strawberry.
  // Produce is listed before dairy, so a produce word wins over egg, milk or butter.
  const hit = (word) => {
    const esc = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (word === 'berr') return /berr/i.test(n);
    return new RegExp('\\b' + esc + 's?\\b', 'i').test(n);
  };
  for (const [aisle, words] of AISLE_WORDS) if (words.some(hit)) return aisle;
  return 'Other';
}

// AI calls go through lib/ai-client: xAI, then OpenAI, then Anthropic.

// ── GENERATE MEAL PLAN ────────────────────────────────────────────────────────
// The whole request stays inside MEAL_PLAN_BUDGET_MS (well under the 90s
// function limit): one AI attempt, one retry if there's time, then a plan
// built from the local food DB. Every day is checked against the calorie
// target (±5%) before it's returned.
// The response provider is always a clean string for an AI plan (the winning provider, 'xai' when the
// primary answered without a tag). Builder plans send no provider at all.
function responseProvider(result) {
  if (!result || (result.source !== 'ai' && result.source !== 'ai_retry')) return (result && result.provider) || undefined;
  return (typeof result.provider === 'string' && result.provider.trim()) || 'xai';
}
const BUILDER_NOTICE = "The AI didn't answer, so this plan was built from our food database to your targets. It didn't use an AI credit.";
// 45s for the whole AI stage, 40s for the one fan-out attempt, 13s for each
// provider inside it: xAI, then OpenAI, then Anthropic can each get a turn
// before the builder. The route stays well under the 90s Vercel maxDuration.
const PLAN_BUDGET_MS = () => Number(process.env.MEAL_PLAN_BUDGET_MS) || 45000;
const PLAN_ATTEMPT_MS = () => Number(process.env.MEAL_PLAN_ATTEMPT_MS) || 40000;
const PLAN_PROVIDER_MS = () => Number(process.env.MEAL_PLAN_PROVIDER_MS) || 13000;
// One day of plan JSON is a few hundred tokens. 1280 fits a pretty-printed
// day, where one 8192-token week did not return inside the old 20s attempt.
const DAY_PLAN_MAX_TOKENS = 1280;
const PLAN_DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function planInput(body) {
  const b = body || {};
  const num = (v, d) => (v === undefined || v === null || v === '' ? d : Number(v));
  const calories = Math.round(num(b.calories, 2000));
  const protein = Math.round(num(b.protein, 150));
  const days = Math.round(num(b.days, 7));
  if (!Number.isFinite(calories) || calories < 1200 || calories > 4500) return { error: 'Daily calories must be between 1200 and 4500.' };
  if (!Number.isFinite(protein) || protein < 30 || protein > 350) return { error: 'Daily protein must be between 30 and 350 g.' };
  if (!Number.isFinite(days) || days < 1 || days > 7) return { error: 'Days must be between 1 and 7.' };
  const goal = ['lose_weight', 'muscle_gain', 'maintain', 'general_fitness'].includes(b.goal) ? b.goal : 'general_fitness';
  // Stop before reading an oversized list (EQA #135 r5 S1): at most 50 items.
  if (Array.isArray(b.dietary) && b.dietary.length > dietGuard.MAX_FILTERS) return { error: 'Too many dietary filters.' };
  // merge: #135 drops null-ish entries first; #125 then rejects anything else that isn't a known filter name.
  const rawDiet = Array.isArray(b.dietary) ? b.dietary.filter((d) => !(d === null || d === undefined || (typeof d === 'string' && ['', 'null', 'undefined', 'none'].includes(d.trim().toLowerCase())))) : b.dietary;
  if (rawDiet !== undefined && rawDiet !== null && (!Array.isArray(rawDiet) || rawDiet.some((d) => typeof d !== 'string'))) {
    return { error: 'Dietary filters must be a list of names.' };
  }
  const dietary = planEngine.normaliseDiet(rawDiet || []);
  const unknown = dietary.filter((d) => !planEngine.DIET_FILTERS.includes(d));
  if (unknown.length) return { error: `Unknown dietary filter: ${unknown.slice(0, 3).join(', ').slice(0, 80)}.` };
  if (dietary.length > 12) return { error: 'Too many dietary filters.' };
  // Only these fields reach the builder and the AI prompt. FitMunch doesn't plan to a price, so a
  // `budget` (or any other extra field) from an older client is dropped here.
  return { calories, protein, days, goal, dietary };
}

function planPrompt({ goal, calories, protein, days, dietary, allergies = [] }, retryReason, onlyDay) {
  const goalLabel = {
    lose_weight: 'lose weight / fat loss',
    muscle_gain: 'build muscle / bulking',
    maintain: 'maintain weight',
    general_fitness: 'general fitness and health',
  }[goal];
  const rules = mealSafety.promptRules({ dietary, allergies });
  const dietaryNote = rules || 'No special dietary requirements.';
  const dayNames = PLAN_DAY_NAMES.slice(0, days).join(', ');
  const span = onlyDay
    ? `Return EXACTLY 1 entry in "days", for ${onlyDay} only.`
    : `Return EXACTLY ${days} entries in "days", in this order: ${dayNames}.`;
  return `You are a nutritionist creating a meal plan for a person in Australia.

Goal: ${goalLabel}
Daily calorie target: ${calories} kcal. Each day's breakfast + lunch + dinner + snack calories MUST add up to ${calories} kcal (within 5%).
Daily protein target: ${protein}g
${dietaryNote}

${span} Every day has all four meals.
Use common everyday ingredients and quick meals (under 30 mins).
Give every ingredient qty as grams or ml with a number first (e.g. "150g", "250ml"), or a count (e.g. "2 large").
${retryReason ? `Your last answer was rejected (${retryReason}). Fix that.\n` : ''}
Return ONLY valid JSON, no markdown:
{"planName":"string","summary":"one sentence","days":[{"day":"Monday","meals":{"breakfast":{"name":"string","ingredients":[{"item":"string","qty":"150g"}],"calories":0,"protein":0,"carbs":0,"fat":0,"prepMins":0},"lunch":{},"dinner":{},"snack":{}}}]}`;
}

/** A saved diet that reads (via listOf, so strings too) as only known filter words; else null. */
function cleanDietList(v) {
  const words = dietGuard.listOf(v);
  return planEngine.normaliseDiet(words).every((d) => planEngine.DIET_FILTERS.includes(d)) ? words : null;
}
/**
 * Saved allergies with the tick appended, never dropping what was saved: a readable value (list,
 * string, flag object) is stored as its words; an odd value is kept as the first element.
 */
function allergiesWith(v, added) {
  const words = dietGuard.listOf(v);
  if (!words.includes(dietGuard.UNREADABLE)) return [...words, ...added];
  return [...(Array.isArray(v) ? v : [v]), ...added];
}

/**
 * The profile patch that saves the ticked filters, or null only when nothing new was ticked.
 * - a saved diet that reads as known filter words ('vegan', ['Gluten Free'], 'none', {}) gets the tick;
 * - any other saved diet ([{name}], 'peanut-free diet', ['Paleo']) is kept as it is, and the tick always
 *   goes into allergies, which every reader also counts as filters (EQA #142 M1).
 */
function filterPatch(stored, sent) {
  const p = stored || {};
  // Readable saved filters only: an unreadable list's ALL_FREE expansion must not count as saved (QA).
  const have = planEngine.normaliseDiet([...dietGuard.listOf(p.dietaryPreferences), ...dietGuard.allergyDiets(p.allergies)]);
  const added = planEngine.normaliseDiet(sent).filter((d) => planEngine.DIET_FILTERS.includes(d) && !have.includes(d));
  if (!added.length) return null;
  const diet = cleanDietList(p.dietaryPreferences);
  if (diet) return { dietaryPreferences: [...diet, ...added] };
  return { allergies: allergiesWith(p.allergies, added) };
}

/**
 * Save ticked filters to the profile (merged, never shrunk) in one locked transaction, so Coach,
 * the weekly review and insights see them too. Skipped when the profile couldn't be read. Best effort:
 * a failed write still serves the checked plan.
 */
async function rememberFilters(userId, sent) {
  if (!planEngine.normaliseDiet(sent).length) return;
  try {
    await require('./server/storage.js').mergeProfileFilters(userId, (stored) => filterPatch(stored, sent));
  } catch (_) { /* the plan is still built from the merged filters */ }
}

/**
 * Diet list for the builder only. Known filters stay first. Typed allergies the builder can
 * match by ingredient name are appended, and so is text it cannot match (so the plan can say so).
 * The response `dietary` field stays the known list from planFilters.
 */
function builderDietary(filters) {
  const known = dietGuard.planFilters(filters);
  const extra = [];
  for (const raw of planEngine.normaliseDiet(filters)) {
    if (planEngine.DIET_FILTERS.includes(raw) || raw === dietGuard.UNREADABLE) continue;
    const terms = planEngine.typedAllergenTerms(raw);
    if (!terms.length) {
      if (!extra.includes(raw)) extra.push(raw);
      continue;
    }
    for (const term of terms) {
      if (!planEngine.DIET_FILTERS.includes(term) && !extra.includes(term)) extra.push(term);
    }
  }
  return extra.length ? [...known, ...extra] : known;
}

const UNCHECKED_PLAN_NOTE = "We couldn't check these meals against your allergies, so check the ingredients.";
/** Past the allergy read budget, meals are still built, and each one is marked not checked (EQA #127 r11 S1). */
function markPlanUnchecked(plan) {
  if (!plan || !Array.isArray(plan.days)) return plan;
  const notes = (Array.isArray(plan.notes) ? plan.notes : []).filter((n) => n !== UNCHECKED_PLAN_NOTE);
  notes.push(UNCHECKED_PLAN_NOTE);
  return {
    ...plan,
    notes,
    days: plan.days.map((d) => {
      if (!d || !d.meals || typeof d.meals !== 'object' || Array.isArray(d.meals)) return d;
      const meals = {};
      for (const [slot, m] of Object.entries(d.meals)) {
        if (!m || typeof m !== 'object') { meals[slot] = m; continue; }
        const swaps = Array.isArray(m.swaps) ? m.swaps.map((s) => (s && typeof s === 'object' ? { ...s, unchecked: true } : s)) : m.swaps;
        meals[slot] = { ...m, unchecked: true, swaps };
      }
      return { ...d, meals };
    }),
  };
}

function builtPlan(input, filters, pastBudget) {
  const dietary = builderDietary(filters);
  const plan = safeSwaps(planEngine.withSwaps(safePlan(planEngine.buildPlan({ ...input, dietary }), input), dietary, input.calories), input);
  return pastBudget ? markPlanUnchecked(plan) : plan;
}

/** Every plan leaves this route through the ingredient-derived allergen and diet check. */
function safePlan(plan, input) {
  return mealSafety.enforcePlan(plan, input).plan;
}

/** Swap options go through the same check (allergies from the profile aren't builder filters). */
function profilePastBudget(profile) {
  return !!(profile && mealSafety.profileFilters(profile).pastBudget);
}
function unreadPlan(res) {
  return res.json({
    success: true,
    source: 'fixed',
    notice: dietGuard.UNREADABLE_NOTICE,
    provider: null,
  });
}

function safeSwaps(plan, input) {
  const excluded = mealSafety.excludedFlags(input);
  // r9: typed allergies with no flag ("banana", "lupin") are checked on swaps too.
  const terms = mealSafety.customTerms(input);
  if (!excluded.size && !terms.size) return plan;
  return { ...plan, days: plan.days.map((d) => ({ ...d, meals: Object.fromEntries(Object.entries(d.meals).map(([k, m]) => [k, Array.isArray(m.swaps) ? { ...m, swaps: m.swaps.filter((x) => !mealSafety.mealProblems(x, excluded, terms)) } : m])) })) };
}

// True when AI weeks may not be shown: a saved filter or allergy exists, or the profile cannot be read.
async function blocksAi(userId) {
  try {
    const profile = await require('./server/storage.js').getProfile(userId);
    const saved = dietGuard.savedFilters(profile);
    if (saved === null || saved.length) return true;
    return mealSafety.profileFilters(profile).allergies.length > 0;
  } catch (_) { return !!process.env.DATABASE_URL; }
}

// The saved safety flag for paths that build a plan without the consent check.
async function savedSettings(userId) {
  try {
    const account = await require('./server/storage.js').getUserById(userId);
    return account && account.settings;
  } catch (_) { return null; }
}

// Withholds a deficit for an underweight profile on every path that serves a plan.
function guardPlan(res, input, profile, settings) {
  // Saved text that raised a concern keeps the plan at maintenance or above.
  const concern = safetyGate.savedCrisis(profile, settings);
  const g = concern ? targetGuard.holdPlanInput(input, profile, safetyGate.SUPPORT_NOTE) : targetGuard.guardPlanInput(input, profile);
  if (!g) return;
  input.goal = g.goal;
  input.calories = g.calories;
  input.protein = g.protein;
  const send = res.json.bind(res);
  res.json = (body) => {
    if (!body || !body.plan || typeof body.plan !== 'object') return send(body);
    const notes = [g.note, ...(Array.isArray(body.plan.notes) ? body.plan.notes : [])];
    return send({ ...body, plan: { ...body.plan, notes }, deficitWithheld: true, targets: { goal: g.goal, calories: g.calories, protein: g.protein } });
  };
}

// An AI week under the calorie floor, or one whose text asks for that, is dropped for the builder week.
function checkedResult(result) {
  if (!result || result.source === 'builder') return result;
  const plan = safetyGate.liftToFloor(result.plan, targetGuard.MIN_KCAL, planEngine.totalsOf);
  if (safetyGate.checkMealPlan(plan)) {
    return { ...result, source: 'builder', provider: null, attempts: [...(result.attempts || []), 'unsafe_intake'] };
  }
  return plan === result.plan ? result : { ...result, plan };
}

router.post('/generate', requireAuth, async (req, res) => {
  if (safetyGate.stopped('/api/meal-plan/generate', req, res)) return undefined;
  const parsed = planInput(req.body);
  if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
  // Plan from the saved filters plus the ones sent: a saved filter always applies, even with nothing ticked.
  // Allergies come from the profile. The profile is read once; if it can't be read, stop rather than plan
  // without the user's allergies. Ticked filters are saved with main's locked mergeProfileFilters.
  // An unfiltered AI request reads it only after the consent check (below).
  let profile = null; let profileRead = false;
  const early = (req.body && req.body.builderOnly === true) || parsed.dietary.length > 0;
  if (early) try { profile = await require('./server/storage.js').getProfile(req.user.userId); profileRead = true; } catch (_) {
    if (process.env.DATABASE_URL) return unreadPlan(res);
  }
  let stored = mealSafety.profileFilters(profile);
  const merged = mealSafety.mergeFilters(stored, { dietary: parsed.dietary });
  const input = { ...parsed, dietary: parsed.dietary, allergies: merged.allergies };
  if (early) guardPlan(res, input, profile, await savedSettings(req.user.userId));
  // Deterministic food-DB plan only: no AI call, no data leaves FitMunch, no
  // credit, so no AI consent is needed. Used by onboarding without consent.
  if (req.body && req.body.builderOnly === true) {
    // Saved filters always apply too; ticked ones are saved first (onboarding, EQA #141 M2). No AI call,
    // so no consent or usage check applies.
    if (profileRead) await rememberFilters(req.user.userId, input.dietary);
    const combined = dietGuard.combineFilters(profile, input.dietary);
    if (dietGuard.unreadable(combined) && !profilePastBudget(profile)) return unreadPlan(res);
    input.dietary = dietGuard.planFilters(combined);
    // Each meal carries up to three builder swaps so the app can swap instantly, offline.
    const past = !!(stored && stored.pastBudget);
    const plan = builtPlan(input, combined, past);
    const body = { success: true, plan, source: 'builder' };
    // Only when the allergy list could not be read. An empty notice would show as a blank line.
    if (dietGuard.unreadable(combined)) body.notice = dietGuard.unreadableNotice(past);
    return res.json(body);
  }
  // Any diet or allergy filter (sent or saved) -> ingredient-checked builder only, never AI meals.
  // Ticked filters are saved to the profile first (merged, never shrunk), so Coach and the
  // weekly review see them too and stay off the AI (live hotfix after #135).
  const filteredPlan = (dietary, pastBudget) => {
    if (dietGuard.unreadable(dietary) && !pastBudget) return unreadPlan(res);
    input.dietary = dietGuard.planFilters(dietary);
    return res.json({
      success: true,
      // r8: the builder week also goes through #127's ingredient check (meals and swaps), so a typed allergy
      // with no builder filter (lupin, kiwi) is honoured too.
      plan: builtPlan(input, dietary, pastBudget),
      source: 'builder',
      notice: dietGuard.unreadable(dietary)
        ? (pastBudget ? dietGuard.unreadableNotice(true) : dietGuard.unreadableNotice(false) + ' ' + dietGuard.PLAN_NOTICE)
        : dietGuard.PLAN_NOTICE,
      dietary: input.dietary,
    });
  };
  if (input.dietary.length) {
    if (profileRead) await rememberFilters(req.user.userId, input.dietary);
    return filteredPlan(dietGuard.combineFilters(profile, input.dietary), !!(stored && stored.pastBudget));
  }
  let job = null; let jobTier = 'free'; let accountSettings = null;
  try {
    let gate = null;
    const hasAi = aiClient.hasProvider();
    if (hasAi) {
      // The AI branch needs the account's explicit Allow. The food-database
      // builder sends nothing to an AI provider, so it needs no consent.
      const { consentResponse } = require('./lib/ai-data-consent');
      const { getUserById } = require('./server/storage.js');
      try {
        const account = await getUserById(req.user.userId);
        accountSettings = account && account.settings;
        const denied = consentResponse(account && account.settings);
        if (denied) return res.status(denied.status).json(denied.body);
      } catch (_) {
        return res.status(503).json({
          success: false,
          error: "We couldn't check your AI settings. Please try again.",
        });
      }
    } else {
      accountSettings = await savedSettings(req.user.userId);
    }
    // Saved filters, read after the consent check and before any usage is charged.
    // If they can't be read, fail closed: builder only.
    let saved;
    try {
      profile = await require('./server/storage.js').getProfile(req.user.userId);
      saved = dietGuard.savedFilters(profile);
      // Typed allergies from the profile go into the AI meal check too (#127).
      const read = mealSafety.profileFilters(profile);
      input.allergies = read.allergies;
      stored = read;
    } catch (_) {
      // A configured database that cannot be read is the notice only. No week, and no model call.
      if (process.env.DATABASE_URL) return unreadPlan(res);
      saved = null;
    }
    guardPlan(res, input, profile, accountSettings);
    if (saved === null || saved.length) return await filteredPlan(saved || [], !!(stored && stored.pastBudget));
    // Saved text raised a concern: the checked builder week, with no model call and no credit.
    if (safetyGate.savedCrisis(profile, accountSettings)) {
      return res.json({ success: true, plan: builtPlan(input, dietGuard.combineFilters(profile, input.dietary), !!(stored && stored.pastBudget)), source: 'builder', provider: null });
    }
    if (hasAi && mealJob.enabled()) {
      // Job path (FM_MEAL_JOBS): read the shared allowance, take the one live slot, charge only on delivery.
      jobTier = await userTier(req.user.userId);
      const snap = await aiUsage.allowanceSnapshot(String(req.user.userId), jobTier);
      if (snap.unavailable) {
        res.set('Retry-After', '3');
        return res.status(503).json({ success: false, error: "We couldn't check your AI usage. Please try again." });
      }
      if (snap.smoke && snap.remaining === 0) {
        return res.status(429).json({ success: false, upgrade: false, limit: snap.limit, used: snap.used, error: 'Smoke account daily AI cap reached.' });
      }
      if (!snap.smoke && snap.remaining === 0) {
        return res.status(429).json({
          success: false, upgrade: true, limit: snap.limit, used: snap.used,
          error: `You've used all ${snap.limit} free AI actions this month. Upgrade for unlimited plans.`,
        });
      }
      const basic = () => builtPlan(input, dietGuard.combineFilters(profile, input.dietary), !!(stored && stored.pastBudget));
      let began;
      try { began = await mealJob.start(req.user.userId, req.body && req.body.requestKey); } catch (_) {
        // Store down: the basic week, no job, no provider call, no charge.
        return res.json({ success: true, plan: basic(), source: 'builder', notice: BUILDER_NOTICE });
      }
      if (!began.created) {
        const j = began.job;
        if (j.status === 'delivered' && began.replay && j.plan && !(await blocksAi(req.user.userId))) {
          return res.json({ success: true, plan: j.plan, source: 'ai', provider: j.provider || undefined, job: mealJob.publicJob(j, { replay: true }), remaining: snap.remaining === undefined ? undefined : snap.remaining });
        }
        if (j.status === 'pending') {
          return res.json({ success: true, plan: basic(), source: 'builder', job: { id: j.id, status: 'pending', reused: true }, remaining: snap.remaining });
        }
        return res.json({ success: true, plan: basic(), source: 'builder', notice: BUILDER_NOTICE, job: { id: j.id, status: j.status } });
      }
      job = began.job;
      gate = { job: true, remaining: snap.remaining };
    } else if (hasAi) {
      // Free-tier gating — plan generation is a heavyweight AI call.
      const tier = await userTier(req.user.userId);
      gate = await aiUsage.checkAndConsume({ userId: String(req.user.userId), tier, feature: 'meal_plan' });
      if (!gate.allowed && gate.unavailable) {
        res.set('Retry-After', '3');
        return res.status(503).json({ success: false, error: "We couldn't check your AI usage. Please try again." });
      }
      if (!gate.allowed && gate.smoke) {
        return res.status(429).json({ success: false, upgrade: false, limit: gate.limit, used: gate.used, error: 'Smoke account daily AI cap reached.' });
      }
      if (!gate.allowed) {
        return res.status(429).json({
          success: false, upgrade: true, limit: gate.limit, used: gate.used,
          error: `You've used all ${gate.limit} free AI actions this month. Upgrade for unlimited plans.`,
        });
      }
      aiUsage.refundSmokeOnFailure(gate, res);
      res.locals.mealPlanGate = gate;
    }

    // One call per day, in parallel. Each call has the chain budget left in the
    // attempt and a per-provider cap, so a slow xAI fails over to the next
    // provider instead of using the whole attempt. A bad or missing day is
    // retried once; if it is still bad the whole week goes to the builder.
    const attemptMs = PLAN_ATTEMPT_MS();
    const providerMs = PLAN_PROVIDER_MS();
    // The fan-out ends before the engine's own attempt timer, so it never races it.
    const fanOutMs = Math.max(100, attemptMs - Math.min(1000, Math.floor(attemptMs * 0.1)));
    const callAi = gate ? (_attempt, signal) => planEngine.requestWeekByDay(input, {
      deadlineMs: fanOutMs,
      // 2.5s to start a day and 4s to retry one; scaled down only for tiny test budgets.
      minCallMs: Math.min(2500, Math.floor(fanOutMs / 4)),
      minRetryMs: Math.min(4000, Math.floor(fanOutMs / 3)),
      signal,
      callDay: ({ day, attempt, reason, budgetMs, signal: daySignal }) => aiClient.chatJson({
        messages: [{ role: 'user', content: planPrompt(input, attempt > 1 ? reason : '', day) }],
        maxTokens: DAY_PLAN_MAX_TOKENS,
        temperature: 0.6,
        route: '/meal-plan/generate',
        budgetMs,
        timeoutMs: providerMs,
        providerTimeoutMs: providerMs,
        signal: daySignal,
      }),
    }).then((r) => {
      if (r && r.used) console.info(`[meal-planner] fan-out calls=${r.used.calls} retries=${r.used.retries} tokens_in=${r.used.tokensIn} tokens_out=${r.used.tokensOut} failed=${r.used.failed.join('|') || '-'}`);
      return r;
    }) : null;
    const started = Date.now();
    const result = checkedResult(await planEngine.generatePlan(input, {
      callAi,
      budgetMs: PLAN_BUDGET_MS(),
      attemptMs,
      maxAttempts: 1, // day retries live inside the fan-out; never re-ask for the whole week
    }));
    if (result.attempts.length) {
      console.warn('[meal-planner] AI plan rejected:', result.attempts.join(', '), '->', result.source, `${Date.now() - started}ms`);
    }

    let remaining = gate ? gate.remaining : undefined;
    let served = result.plan;
    if (job) {
      // Charge exactly once, in the delivery transaction. A builder week, a changed profile, an expired
      // job, a used-up cap or any store error all give the basic week and take no credit.
      let delivered = null;
      if (result.source !== 'builder' && !(await blocksAi(req.user.userId))) {
        try {
          const safe = safePlan(served, input);
          const d = await mealJob.deliver({ jobId: job.id, userId: req.user.userId, tier: jobTier, plan: safe, provider: responseProvider(result) });
          if (d.outcome === 'delivered') { delivered = { plan: safe, remaining: d.remaining }; }
        } catch (e) { console.error('[meal-planner] delivery failed, serving basic week:', e && e.message); }
      }
      if (!delivered) {
        try { await mealJob.finishBuilder(job.id); } catch (_) { /* the deadline closes it */ }
        return res.json({
          success: true, plan: builtPlan(input, dietGuard.combineFilters(profile, input.dietary), !!(stored && stored.pastBudget)),
          source: 'builder', notice: BUILDER_NOTICE, job: { id: job.id, status: 'done_builder' }, remaining: gate.remaining,
        });
      }
      res.locals.aiAnswered = true;
      return res.json({
        success: true, plan: delivered.plan, source: result.source, provider: responseProvider(result),
        remaining: delivered.remaining === null ? undefined : delivered.remaining,
        job: { id: job.id, status: 'delivered', deliveredNow: true },
      });
    }
    if (result.source === 'builder') {
      // No AI plan was used, so the user keeps their AI credit. Attach swaps on this fallback week.
      if (gate && await aiUsage.refundAiCall(gate, { userId: String(req.user.userId), feature: 'meal_plan' }) && typeof remaining === 'number') remaining += 1;
      served = builtPlan(input, dietGuard.combineFilters(profile, input.dietary), !!(stored && stored.pastBudget));
    } else {
      res.locals.aiAnswered = true;
      served = safePlan(served, input);
    }
    res.json({
      success: true,
      plan: served,
      source: result.source,
      notice: result.source === 'builder' ? BUILDER_NOTICE : undefined,
      provider: responseProvider(result),
      remaining,
    });
  } catch (err) {
    // Last resort: never leave the user with a 500 for a plan. Give the credit back first.
    const spent = res.locals && res.locals.mealPlanGate;
    if (job) { try { await mealJob.finishBuilder(job.id); } catch (_) { /* deadline closes it */ } }
    if (spent) await aiUsage.refundAiCall(spent, { userId: String(req.user.userId), feature: 'meal_plan' });
    try {
      console.error('[meal-planner] generate failed, serving built plan:', err && err.message);
      const plan = builtPlan(input, dietGuard.combineFilters(profile, input.dietary), !!(stored && stored.pastBudget));
      return res.json({ success: true, plan, source: 'builder', notice: BUILDER_NOTICE });
    } catch (_) {
      return res.status(503).json({ success: false, error: "We couldn't build your plan right now. Please try again in a minute." });
    }
  }
});

// -- AI week jobs (FM_MEAL_JOBS) --
// The server decides which job is current. The app shows it or nothing.
async function currentJobHandler(req, res) {
  if (!mealJob.enabled()) return res.json({ success: true, current: false, jobs: false });
  try {
    let j = await mealJob.current(req.user.userId);
    if (j && j.status === 'delivered' && await blocksAi(req.user.userId)) { await mealJob.retire(req.user.userId); j = null; }
    if (!j) return res.json({ success: true, current: false, jobs: true });
    return res.json({ success: true, current: true, jobs: true, job: mealJob.publicJob(j) });
  } catch (_) {
    return res.status(503).json({ success: false, error: "We couldn't check your plan just now. Please try again." });
  }
}
router.get('/jobs/current', requireAuth, currentJobHandler);
router.get('/jobs', requireAuth, currentJobHandler);
router.get('/jobs/active', requireAuth, currentJobHandler);
router.get('/jobs/latest', requireAuth, currentJobHandler);
router.post('/jobs/:id/ack', requireAuth, async (req, res) => {
  try {
    const ok = await mealJob.ack(req.user.userId, req.params.id);
    if (!ok) return res.status(404).json({ success: false, error: 'Not found' });
    return res.json({ success: true });
  } catch (_) {
    return res.status(503).json({ success: false, error: 'Please try again.' });
  }
});

// ── GENERATE SHOPPING LIST FROM PLAN ─────────────────────────────────────────
router.post('/shopping', requireAuth, async (req, res) => {
  try {
    const { plan, excludeOwned = [] } = req.body;
    if (!plan || !Array.isArray(plan.days)) return res.status(400).json({ success: false, error: 'Plan required' });

    // Combine every ingredient across the plan (same item + unit summed).
    const owned = (Array.isArray(excludeOwned) ? excludeOwned : []).map((e) => String(e).toLowerCase());
    const items = planEngine.aggregateShoppingList(plan)
      .filter((i) => !owned.some((e) => e && e.includes(i.name.toLowerCase())))
      .map((i) => {
        return {
          name: i.name,
          qty: i.qty,
          amounts: i.amounts,
          meals: i.meals,
          aisle: aisleFor(i.name),
        };
      });

    // Group by aisle
    const byAisle = {};
    for (const item of items) {
      if (!byAisle[item.aisle]) byAisle[item.aisle] = [];
      byAisle[item.aisle].push(item);
    }

    // Sort aisles
    const aisleOrder = AISLE_ORDER;
    const sortedAisles = Object.keys(byAisle).sort((a,b) =>
      (aisleOrder.indexOf(a)+1||99) - (aisleOrder.indexOf(b)+1||99)
    );

    const itemCount = items.length;

    res.json({
      success: true,
      list: {
        name: (plan.planName || 'Week') + ': shopping list',
        itemCount,
        byAisle: Object.fromEntries(sortedAisles.map(a => [a, byAisle[a]])),
        aisleOrder: sortedAisles,
        aisleIcons: AISLE_ICONS,
        items,
      }
    });
  } catch(err) {
    sendApiError(res, err, '[meal-planner/shopping]');
  }
});

// ── INFO ENDPOINTS ──────────────────────────────────────────────────────────

router.get('/', (_req, res) => res.json({
  service: 'fitmunch-meal-planner',
  version: '1.0.0',
  endpoints: {
    'POST /api/meal-plan/generate': 'AI-generated 7-day meal plan (requires auth + JWT)',
    'GET /api/meal-plan/generate': 'Returns this info',
    'POST /api/meal-plan/shopping': 'Consolidated ingredient list (requires auth + plan data)',
  },
  requiresAuth: true,
  aiProvider: aiClient.providerName() || 'none',
}));

router.get('/generate', (_req, res) => res.json({
  ok: true,
  method: 'POST /api/meal-plan/generate',
  description: 'Generate a 7-day AI meal plan using xAI, OpenAI, or Anthropic',
  auth: 'Bearer JWT required',
  body: {
    goal: 'lose_weight | muscle_gain | maintain | general_fitness',
    calories: 2000,
    protein: 150,
    days: 7,
    dietary: '[] (e.g. ["vegetarian", "gluten-free"])',
  },
}));

module.exports = router;
module.exports.filterPatch = filterPatch;
// Read by the store-name sweep test.
router.AI_PROMPTS = { planPrompt };
router.planInput = planInput;
