'use strict';
/**
 * FitMunch AI Meal Planner
 * POST /api/meal-plan/generate — AI-generated 7-day plan
 * POST /api/meal-plan/shopping  — consolidated shopping list, grouped by aisle
 */

const express = require('express');
const jwt     = require('jsonwebtoken');
const aiClient = require('./lib/ai-client');
const aiUsage  = require('./lib/ai-usage');
const { sendApiError } = require('./lib/public-error');
const planEngine = require('./lib/meal-plan-engine');
const planJobs = require('./lib/meal-plan-job');
const mealSafety = require('./lib/meal-safety');
const dietGuard = require('./lib/diet-guard');
const { shoppingAisle } = require('./lib/grocery-aisle');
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
const BUILDER_NOTICE = "This is a basic plan from our food database, built to your targets. It didn't use an AI credit.";
const PLAN_BUDGET_MS = () => Number(process.env.MEAL_PLAN_BUDGET_MS) || 25000;
const PLAN_ATTEMPT_MS = () => Number(process.env.MEAL_PLAN_ATTEMPT_MS) || 20000;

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

function planPrompt({ goal, calories, protein, days, dietary, allergies = [] }, retryReason) {
  const goalLabel = {
    lose_weight: 'lose weight / fat loss',
    muscle_gain: 'build muscle / bulking',
    maintain: 'maintain weight',
    general_fitness: 'general fitness and health',
  }[goal];
  const rules = mealSafety.promptRules({ dietary, allergies });
  const dietaryNote = rules || 'No special dietary requirements.';
  const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].slice(0, days).join(', ');
  return `You are a nutritionist creating a meal plan for a person in Australia.

Goal: ${goalLabel}
Daily calorie target: ${calories} kcal. Each day's breakfast + lunch + dinner + snack calories MUST add up to ${calories} kcal (within 5%).
Daily protein target: ${protein}g
${dietaryNote}

Return EXACTLY ${days} entries in "days", in this order: ${dayNames}. Every day has all four meals.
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

function planSnapshot(input) {
  return {
    calories: input.calories,
    protein: input.protein,
    days: input.days,
    goal: input.goal,
    dietary: Array.isArray(input.dietary) ? input.dietary.slice() : [],
    allergies: Array.isArray(input.allergies) ? input.allergies.slice() : [],
  };
}

/**
 * Runs after the response. Charges one credit only when every day came back
 * as AI. A timeout, a provider error, or a lost race keeps the basic plan
 * and does not leave a charge behind.
 */
async function deliverAiWeek(job) {
  const input = job.input || {};
  let lastReason = '';
  const stop = new AbortController();
  job.controller = stop;
  // Start the model call before the database claim. The response must not wait
  // for the claim, and callers that check for an AI request must see it immediately.
  const resultP = planEngine.generatePlan(input, {
    signal: stop.signal,
    callAi: (attempt, signal) => aiClient.chatJson({
      messages: [{ role: 'user', content: planPrompt(input, attempt > 1 ? lastReason : '') }],
      maxTokens: 8192,
      temperature: 0.6,
      route: '/meal-plan/generate',
      signal,
    }).then((r) => {
      if (r && !r.ok) lastReason = r.error || '';
      return r;
    }),
    budgetMs: PLAN_BUDGET_MS(),
    attemptMs: PLAN_ATTEMPT_MS(),
  });
  const owned = await planJobs.claim(job);
  if (owned === false || job.superseded) {
    job.superseded = true;
    job.handedOff = owned === false;
    stop.abort();
    await resultP.catch(() => {});
    return;
  }
  let result = { source: 'builder' };
  try {
    result = await resultP;
  } catch (_) {
    result = { source: 'builder' };
  }
  let source = 'builder';
  let plan = null;
  let charged = null;
  if (!job.superseded && result && result.source && result.source !== 'builder' && result.plan) {
    try {
      const gate = await aiUsage.checkAndConsume({
        userId: String(job.userId),
        tier: job.tier || 'free',
        feature: 'meal_plan',
      });
      if (job.superseded) {
        if (gate && gate.allowed) {
          try { await aiUsage.refundAiCall(gate, { userId: String(job.userId), feature: 'meal_plan' }); } catch (_) {}
        }
      } else if (gate && gate.allowed) {
        charged = gate;
        plan = safePlan(result.plan, input);
        source = 'ai';
      }
    } catch (_) {
      source = 'builder';
      plan = null;
      charged = null;
    }
  }
  if (job.superseded) {
    source = 'builder';
    plan = null;
    charged = null;
  }
  job.status = 'done';
  job.source = source;
  job.plan = source === 'ai' ? plan : null;
  job.notice = source === 'ai' ? null : BUILDER_NOTICE;
  const claim = await planJobs.finish(job);
  if (claim === false && charged) {
    try { await aiUsage.refundAiCall(charged, { userId: String(job.userId), feature: 'meal_plan' }); } catch (_) {}
  }
}

function safeSwaps(plan, input) {
  const excluded = mealSafety.excludedFlags(input);
  // r9: typed allergies with no flag ("banana", "lupin") are checked on swaps too.
  const terms = mealSafety.customTerms(input);
  if (!excluded.size && !terms.size) return plan;
  return { ...plan, days: plan.days.map((d) => ({ ...d, meals: Object.fromEntries(Object.entries(d.meals).map(([k, m]) => [k, Array.isArray(m.swaps) ? { ...m, swaps: m.swaps.filter((x) => !mealSafety.mealProblems(x, excluded, terms)) } : m])) })) };
}

router.post('/generate', requireAuth, async (req, res) => {
  const parsed = planInput(req.body);
  if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
  // Plan from the saved filters plus the ones sent: a saved filter always applies, even with nothing ticked.
  // Allergies come from the profile. The profile is read once; if it can't be read, stop rather than plan
  // without the user's allergies. Ticked filters are saved with main's locked mergeProfileFilters.
  // An unfiltered AI request reads it only after the consent check (below).
  let profile = null; let profileRead = false;
  const early = (req.body && req.body.builderOnly === true) || parsed.dietary.length > 0;
  if (early) try { profile = await require('./server/storage.js').getProfile(req.user.userId); profileRead = true; } catch (_) {
    if (process.env.DATABASE_URL) {
      planJobs.retireUser(req.user.userId);
      return unreadPlan(res);
    }
  }
  let stored = mealSafety.profileFilters(profile);
  const merged = mealSafety.mergeFilters(stored, { dietary: parsed.dietary });
  const input = { ...parsed, dietary: parsed.dietary, allergies: merged.allergies };
  // Deterministic food-DB plan only: no AI call, no data leaves FitMunch, no
  // credit, so no AI consent is needed. Used by onboarding without consent.
  if (req.body && req.body.builderOnly === true) {
    // Saved filters always apply too; ticked ones are saved first (onboarding, EQA #141 M2). No AI call,
    // so no consent or usage check applies. Drop any AI week still running for this account.
    planJobs.retireUser(req.user.userId);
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
    planJobs.retireUser(req.user.userId);
    if (profileRead) await rememberFilters(req.user.userId, input.dietary);
    return filteredPlan(dietGuard.combineFilters(profile, input.dietary), !!(stored && stored.pastBudget));
  }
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
        const denied = consentResponse(account && account.settings);
        if (denied) return res.status(denied.status).json(denied.body);
      } catch (_) {
        return res.status(503).json({
          success: false,
          error: "We couldn't check your AI settings. Please try again.",
        });
      }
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
      if (process.env.DATABASE_URL) {
        planJobs.retireUser(req.user.userId);
        return unreadPlan(res);
      }
      saved = null;
    }
    if (saved === null || saved.length) {
      planJobs.retireUser(req.user.userId);
      return await filteredPlan(saved || [], !!(stored && stored.pastBudget));
    }
    let tier = 'free';
    if (hasAi) {
      // The allowance is checked up front so a capped account still gets a 429.
      // The credit is given back before the response. It is taken again only
      // when the background job actually delivers an AI week.
      tier = await userTier(req.user.userId);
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
    }

    if (gate && gate.allowed) res.locals.mealPlanGate = gate;
    const served = builtPlan(input, dietGuard.combineFilters(profile, input.dietary), !!(stored && stored.pastBudget));
    let remaining = gate ? gate.remaining : undefined;
    const released = gate ? await aiUsage.refundAiCall(gate, { userId: String(req.user.userId), feature: 'meal_plan' }) : false;
    if (released && typeof remaining === 'number') remaining += 1;
    res.locals.mealPlanGate = null;
    let job = null;
    if (gate && gate.allowed) {
      job = planJobs.createPending({
        userId: req.user.userId,
        notice: BUILDER_NOTICE,
        input: planSnapshot(input),
        tier,
      });
      const storedJob = await planJobs.writeJob(job);
      if (storedJob === 'failed') {
        job.superseded = true;
        job.status = 'done';
        job.source = 'builder';
        job.plan = null;
        job = null;
      } else {
        planJobs.start(job, deliverAiWeek, { supersede: true });
      }
    }
    const body = {
      success: true,
      plan: served,
      source: 'builder',
      notice: BUILDER_NOTICE,
      remaining,
    };
    if (job) body.job = { id: job.id, status: 'pending' };
    res.json(body);
  } catch (err) {
    // Last resort: never leave the user with a 500 for a plan. Give the credit back first.
    const spent = res.locals && res.locals.mealPlanGate;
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

// ── BACKGROUND JOB STATUS ────────────────────────────────────────────────────
router.get('/jobs/:id', requireAuth, async (req, res) => {
  const job = await planJobs.getForUser(req.params.id, req.user.userId);
  if (!job) return res.status(404).json({ success: false, error: 'Plan job not found' });
  if (job.status !== 'done' && job.input) planJobs.start(job, deliverAiWeek);
  res.json(planJobs.view(job));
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
