'use strict';
/**
 * FitMunch AI router: the one table that decides which tasks go through
 * OpenRouter, and the one place that talks to it. lib/ai-client.js calls
 * plan() first; a null plan means "use today's provider chain untouched".
 *
 * Off by default. It only runs when AI_OPENROUTER_ENABLED is "true" or "1"
 * and OPENROUTER_API_KEY is set. Any failure (timeout, network error, HTTP
 * error, error object in a 200 body, empty output, output that fails the
 * task's shape check) is reported to the caller, which falls back to the
 * existing xAI -> OpenAI -> Anthropic chain.
 *
 * Privacy: every request excludes China-hosted providers (same list as the
 * eval catalog), denies data collection and requires zero data retention
 * hosts. Logs carry task, model name, latency and a fallback flag only.
 * The key is sent in the Authorization header and nowhere else.
 */

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

// Exactly the "blocked" list in the eval catalog (meta/catalog.json).
const BLOCKED_PROVIDERS = Object.freeze([
  'alibaba', 'baidu', 'bytedance', 'deepseek', 'huawei', 'minimax', 'moonshotai', 'nex-agi',
  'novita', 'qwen', 'siliconflow', 'stepfun', 'streamlake', 'tencent', 'volcengine', 'xiaomi',
  'z-ai', 'zhipu',
]);

const DEEPSEEK = 'deepseek/deepseek-v4.1-flash';
const HAIKU = 'anthropic/claude-haiku-5.5';

// Below this much budget there is no room for an OpenRouter try plus a fallback.
const MIN_ATTEMPT_MS = 2500;
const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 60000;
const VISION_DETAIL = 'high';

function nonEmpty(text) {
  return typeof text === 'string' && text.trim().length > 0;
}

// Same extraction as chatJson in ai-client.js.
function parseObject(text) {
  const match = String(text || '').match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const data = JSON.parse(match[0]);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch (_) {
    return null;
  }
}

// -- Output shape checks. Each accepts what today's caller accepts. --

// meal-plan-engine pickPlanDay: a days array holding a day with meals, or a single day with meals.
function checkMealPlan(text) {
  const data = parseObject(text);
  if (!data) return false;
  if (Array.isArray(data.days) && data.days.length) {
    return data.days.some((d) => d && typeof d === 'object' && d.meals && typeof d.meals === 'object');
  }
  return !!(data.meals && typeof data.meals === 'object' && !Array.isArray(data.meals));
}

// api_server.js weekly review: polishReview reads headline, wins, focus and score.
// Something the customer can read has to be in headline, wins or focus.
function checkWeeklyReview(text) {
  const data = parseObject(text);
  if (!data) return false;
  const list = (v) => Array.isArray(v) && v.some(nonEmpty);
  return nonEmpty(data.headline) || list(data.wins) || list(data.focus);
}

// receipt-scan-core parseVisionItems: a JSON array, or an object with an items array.
// Plain-text vision calls (the smoke test) only need non-empty text.
function checkReceipt(text, req) {
  if (!nonEmpty(text)) return false;
  if (!req || !req.jsonMode) return true;
  const raw = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let data;
  try {
    data = JSON.parse(raw);
  } catch (_) {
    const match = raw.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    if (!match) return false;
    try { data = JSON.parse(match[0]); } catch (__) { return false; }
  }
  const list = Array.isArray(data) ? data : (data && data.items);
  return Array.isArray(list) && list.length > 0;
}

// -- The routing table --
// model: default OpenRouter id. modelEnv: per-task override ("off" or "current" keeps today's chain).
// timeoutMs: default OpenRouter attempt limit; AI_OPENROUTER_TIMEOUT_MS_<timeoutKey> overrides it.
// Timeouts sit above each model's measured p95 in the eval and leave the caller's budget for the fallback.
const TASKS = Object.freeze({
  daily_insight: { model: DEEPSEEK, modelEnv: 'AI_MODEL_DAILY_INSIGHT', timeoutKey: 'DAILY_INSIGHT', timeoutMs: 8000, kind: 'text', check: nonEmpty },
  coach_chat: { model: DEEPSEEK, modelEnv: 'AI_MODEL_COACH_CHAT', timeoutKey: 'COACH_CHAT', timeoutMs: 10000, kind: 'text', check: nonEmpty },
  meal_plan: { model: DEEPSEEK, modelEnv: 'AI_MODEL_MEAL_PLAN', timeoutKey: 'MEAL_PLAN', timeoutMs: 10000, kind: 'json', check: checkMealPlan },
  receipt_scan: { model: DEEPSEEK, modelEnv: 'AI_MODEL_RECEIPT_SCAN', timeoutKey: 'RECEIPT_SCAN', timeoutMs: 8000, kind: 'vision', check: checkReceipt },
  weekly_review: { model: HAIKU, modelEnv: 'AI_MODEL_WEEKLY_REVIEW', timeoutKey: 'WEEKLY_REVIEW', timeoutMs: 20000, kind: 'json', check: checkWeeklyReview },
});

// Callers' existing `route` option. '/ai/workout-plan' and anything else is absent on purpose.
const CHAT_ROUTES = Object.freeze({
  '/ai/insight': 'daily_insight',
  '/ai/chat': 'coach_chat',
  '/meal-plan/generate': 'meal_plan',
  '/ai/weekly-review': 'weekly_review',
});
// Vision calls with no route (the receipt smoke test) are receipt reads too.
const VISION_ROUTES = Object.freeze({
  '/receipt/scan': 'receipt_scan',
  '/receipt/first-scan': 'receipt_scan',
});

// -- Environment --

function envValue(name) {
  const v = process.env[name];
  return typeof v === 'string' ? v.trim() : '';
}

function flagOn() {
  const v = envValue('AI_OPENROUTER_ENABLED').toLowerCase();
  return v === 'true' || v === '1';
}

/** True when the flag is on and a key is present. */
function available() {
  return flagOn() && envValue('OPENROUTER_API_KEY') !== '';
}

const MODEL_ID_RE = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/i;

/** Model for a task, or null to keep today's chain for it. */
function modelFor(id) {
  const task = TASKS[id];
  const raw = envValue(task.modelEnv);
  if (!raw) return task.model;
  const lower = raw.toLowerCase();
  if (lower === 'off' || lower === 'current') return null;
  // A mistyped override must not send health data to an unintended model.
  if (!MODEL_ID_RE.test(raw)) return null;
  // Receipt photos are never sent to Anthropic (privacy policy).
  if (id === 'receipt_scan' && /^anthropic\//i.test(raw)) return null;
  return raw;
}

function taskTimeoutMs(id) {
  const task = TASKS[id];
  const n = Number(envValue(`AI_OPENROUTER_TIMEOUT_MS_${task.timeoutKey}`));
  if (Number.isFinite(n) && n >= MIN_TIMEOUT_MS) return Math.min(MAX_TIMEOUT_MS, Math.round(n));
  return task.timeoutMs;
}

function taskFor(kind, route) {
  const own = (table, k) => (Object.prototype.hasOwnProperty.call(table, k) ? table[k] : null);
  if (kind === 'vision') return own(VISION_ROUTES, route) || (!route ? 'receipt_scan' : null);
  return own(CHAT_ROUTES, route);
}

/**
 * Decide whether this call goes to OpenRouter first.
 * @param {{ kind: 'chat'|'vision', route?: string, forceProvider?: string, budgetMs?: number,
 *           timeoutMs?: number, visionFirstMs?: number }} call
 * @returns {null | { task: string, model: string, timeoutMs: number, json: boolean }}
 */
function plan(call) {
  const c = call || {};
  if (!available() || c.forceProvider) return null;
  const { scopeHasCurrentConsent, hasCurrentConsent } = require('./ai-data-consent');
  if (!scopeHasCurrentConsent()) return null;
  void hasCurrentConsent;
  const task = taskFor(c.kind, c.route);
  if (!task) return null;
  const model = modelFor(task);
  if (!model) return null;
  let limit = taskTimeoutMs(task);
  const own = Number(c.timeoutMs);
  if (own > 0) limit = Math.min(limit, own);
  const budget = Number(c.budgetMs);
  if (budget > 0) {
    // The fallback keeps at least half of the caller's budget.
    const half = Math.floor(budget / 2);
    if (half < MIN_ATTEMPT_MS) return null;
    limit = Math.min(limit, half);
  }
  const first = Number(c.visionFirstMs);
  if (first > 0) limit = Math.min(limit, Math.max(2000, first - 10000));
  return { task, model, timeoutMs: Math.max(MIN_TIMEOUT_MS, limit), json: TASKS[task].kind !== 'text' };
}

// -- Request --

function chatMessages(system, messages) {
  const list = [
    ...(system ? [{ role: 'system', content: system }] : []),
    ...(messages || []).filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })),
  ];
  if (!list.length) list.push({ role: 'user', content: 'Hello' });
  return list;
}

function visionMessages({ imageBase64, mimeType, prompt }) {
  return [{
    role: 'user',
    content: [
      { type: 'text', text: prompt || 'Read this receipt.' },
      { type: 'image_url', image_url: { url: `data:${mimeType || 'image/jpeg'};base64,${imageBase64}`, detail: VISION_DETAIL } },
    ],
  }];
}

function requestBody(p, req) {
  const body = { model: p.model, messages: req.messages, max_tokens: req.maxTokens };
  // Claude Haiku 5.5 hosts do not accept temperature; require_parameters would fail the request.
  if (req.temperature !== undefined && !/^anthropic\//i.test(p.model)) body.temperature = req.temperature;
  if (p.json || req.jsonMode) body.response_format = { type: 'json_object' };
  // The candidates ran with reasoning off in the eval.
  body.reasoning = { effort: 'none' };
  body.provider = {
    ignore: [...BLOCKED_PROVIDERS],
    data_collection: 'deny',
    zdr: true,
    allow_fallbacks: true,
    require_parameters: true,
  };
  return body;
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((x) => x && x.type === 'text').map((x) => x.text || '').join('');
  return '';
}

function tokens(v) {
  const n = Number(v);
  return v !== undefined && v !== null && v !== '' && Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
}

/**
 * One OpenRouter call. Never throws. Resolves to
 *   { ok: true, provider: 'openrouter', model, text, status, usage, latencyMs }
 *   { ok: false, reason, status?, aborted?, latencyMs }
 * reason is one of: missing_key, aborted, timeout, network, http_error, provider_error,
 * bad_response, empty, schema. It is a fixed label, never provider text.
 * @param {{ task: string, model: string, timeoutMs: number, json: boolean }} p
 * @param {{ messages: object[], maxTokens: number, temperature?: number, jsonMode?: boolean }} req
 * @param {AbortSignal=} signal caller signal; when it fires the attempt stops and the caller must not fall back
 */
async function attempt(p, req, signal) {
  const started = Date.now();
  const done = (r) => ({ ...r, latencyMs: Date.now() - started });
  const key = envValue('OPENROUTER_API_KEY');
  if (!key) return done({ ok: false, reason: 'missing_key' });
  if (signal && signal.aborted) return done({ ok: false, reason: 'aborted', aborted: true });

  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, p.timeoutMs);
  const relay = () => ctrl.abort();
  if (signal) signal.addEventListener('abort', relay, { once: true });
  try {
    const res = await fetch(OPENROUTER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(requestBody(p, req)),
      signal: ctrl.signal,
      redirect: 'error',
    });
    const status = res.status;
    let raw = '';
    try { raw = await res.text(); } catch (e) {
      if (signal && signal.aborted) return done({ ok: false, reason: 'aborted', aborted: true });
      return done({ ok: false, reason: timedOut ? 'timeout' : 'network', status });
    }
    if (!res.ok) return done({ ok: false, reason: 'http_error', status });
    let data;
    try { data = JSON.parse(raw); } catch (_) { return done({ ok: false, reason: 'bad_response', status }); }
    const choice = data && data.choices && data.choices[0];
    if (!data || data.error || !choice || choice.error || choice.finish_reason === 'error') return done({ ok: false, reason: 'provider_error', status });
    const text = contentText(choice.message && choice.message.content);
    if (!nonEmpty(text)) return done({ ok: false, reason: 'empty', status });
    if (!TASKS[p.task].check(text, req)) return done({ ok: false, reason: 'schema', status });
    return done({
      ok: true,
      provider: 'openrouter',
      status,
      model: p.model,
      text,
      usage: { promptTokens: tokens(data.usage && data.usage.prompt_tokens), completionTokens: tokens(data.usage && data.usage.completion_tokens) },
    });
  } catch (e) {
    if (signal && signal.aborted) return done({ ok: false, reason: 'aborted', aborted: true });
    return done({ ok: false, reason: timedOut ? 'timeout' : 'network' });
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', relay);
  }
}

/** One line per routed call: task, model that answered, latency and whether the old chain answered. */
function logServed({ task, model, latencyMs, fallback }) {
  const ms = Math.max(0, Math.round(Number(latencyMs) || 0));
  console.info(`[ai-router] task=${task} model=${model || 'none'} latency_ms=${ms} fallback=${fallback ? 'true' : 'false'}`);
}

module.exports = {
  OPENROUTER_URL,
  BLOCKED_PROVIDERS,
  TASKS,
  CHAT_ROUTES,
  VISION_ROUTES,
  available,
  plan,
  attempt,
  chatMessages,
  visionMessages,
  requestBody,
  logServed,
};
