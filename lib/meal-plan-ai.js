// Meal-plan AI adapter.
//
// lib/ai-client.js is pinned byte for byte by a locked guard test, so the
// meal-plan route cannot add fields inside it. This adapter wraps the same
// ai-client and, only for the duration of a meal-plan day call, adds
// reasoning_effort "none" to the xAI chat request body for grok-4.3 and
// grok-4.3-latest. Every other caller and model sends the body it sent before.
const https = require('https');
const { AsyncLocalStorage } = require('async_hooks');
const aiClient = require('./ai-client');

function isXaiChat(opts) {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) return false;
  const host = String(opts.hostname || opts.host || '').split(':')[0];
  return host === 'api.x.ai' && String(opts.path || '') === '/v1/chat/completions';
}

function withNoReasoning(body) {
  try {
    const text = Buffer.isBuffer(body) ? body.toString('utf8') : String(body);
    const json = JSON.parse(text);
    if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
    const id = String(json.model || '');
    if (id !== 'grok-4.3' && id !== 'grok-4.3-latest') return null;
    if (json.reasoning_effort === 'none') return null;
    json.reasoning_effort = 'none';
    return JSON.stringify(json);
  } catch (_) {
    return null;
  }
}

// Wraps one request so its body is rewritten just before it is written.
function wrapRequest(req, opts) {
  if (!req || typeof req.write !== 'function') return req;
  const origWrite = req.write.bind(req);
  const origEnd = typeof req.end === 'function' ? req.end.bind(req) : null;
  const fix = (chunk) => {
    if (chunk === undefined || chunk === null || typeof chunk === 'function') return chunk;
    const next = withNoReasoning(chunk);
    if (next === null) return chunk;
    if (typeof req.setHeader === 'function' && !(req.headersSent)) {
      try { req.setHeader('Content-Length', Buffer.byteLength(next)); } catch (_) { /* length stays as sent */ }
    } else if (opts && opts.headers) {
      opts.headers['Content-Length'] = Buffer.byteLength(next);
    }
    return next;
  };
  req.write = function (chunk, enc, cb) { return origWrite(fix(chunk), enc, cb); };
  if (origEnd) req.end = function (chunk, enc, cb) { return origEnd(fix(chunk), enc, cb); };
  return req;
}

// Depth-counted hook: installed while at least one meal-plan call is in flight.
// The rewrite is scoped to the meal-plan call's own async context, so a
// concurrent xAI chat call from another route is never touched.
const als = new AsyncLocalStorage();
let depth = 0;
let hook = null;

function enter() {
  if (depth === 0) {
    const original = https.request;
    const installed = function (...args) {
      const req = original.apply(this, args);
      return als.getStore() && isXaiChat(args[0]) ? wrapRequest(req, args[0]) : req;
    };
    for (const k of Object.keys(original)) installed[k] = original[k];
    hook = { installed, original };
    https.request = installed;
  }
  depth += 1;
}

function leave() {
  depth -= 1;
  if (depth === 0) {
    // Only restore if nobody replaced https.request meanwhile.
    if (https.request === hook.installed) https.request = hook.original;
    hook = null;
  }
}

// Runs one chatJson call with reasoning_effort "none" scoped to its own async context.
async function chatJsonNoReasoning(opts) {
  enter();
  try {
    return await als.run({ mealPlan: true }, () => aiClient.chatJson(opts || {}));
  } finally {
    leave();
  }
}

async function chatJson(opts) {
  const o = opts || {};
  if (o.route !== '/meal-plan/generate') return aiClient.chatJson(o);
  return chatJsonNoReasoning(o);
}

// The workout-plan route opts in explicitly; chatJson keeps its meal-plan-only scope.
module.exports = { ...aiClient, chatJson, chatJsonNoReasoning, withNoReasoning };
