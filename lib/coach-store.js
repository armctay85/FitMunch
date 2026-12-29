'use strict';

const crypto = require('crypto');
const { Pool } = require('pg');
const pgSsl = require('./pg-ssl');
const {
  adherenceFromLogs,
  resolveCoachClientLimit,
  transitionPlanStatus,
} = require('./coach-plan');
const { sanitizePlan, DROP_KEYS } = require('./sanitize-plan');

const PREVIEW_PT = Object.freeze({
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Trainer',
  email: 'pt-test@fitmunch.test',
  role: 'pt',
});

const PREVIEW_CLIENT = Object.freeze({
  id: '00000000-0000-4000-8000-0000000000b1',
  label: 'Client A',
  email: 'client@fitmunch.test',
});

const DDL = `
CREATE TABLE IF NOT EXISTS coach_branding (
  pt_id TEXT PRIMARY KEY,
  practice_name TEXT,
  accent TEXT,
  logo_data_url TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS coach_plans (
  id TEXT PRIMARY KEY,
  pt_id TEXT NOT NULL,
  client_id TEXT,
  client_label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  token TEXT UNIQUE,
  payload JSONB NOT NULL,
  sent_at TIMESTAMPTZ,
  viewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS coach_plans_pt_idx ON coach_plans (pt_id);
`;

let pool = null;
let schemaReady = null;
const memory = blankMemory();

function blankMemory() {
  return {
    plans: new Map(),
    branding: new Map(),
    limits: new Map(),
    logs: new Map(),
    profiles: new Map(),
  };
}

function previewEnabled() {
  if (process.env.COACH_PREVIEW === '0') return false;
  if (process.env.COACH_PREVIEW === '1') return true;
  if (process.env.VERCEL_ENV === 'preview') return true;
  if (process.env.JEST_WORKER_ID) return true;
  return process.env.NODE_ENV !== 'production';
}

function previewLogs(now) {
  const end = now ? new Date(now) : new Date();
  const logs = [];
  for (const ago of [0, 1, 2, 4]) {
    const date = new Date(end);
    date.setUTCHours(12, 0, 0, 0);
    date.setUTCDate(date.getUTCDate() - ago);
    logs.push(
      { date: date.toISOString(), calories: 500, protein: 30, carbs: 50, fat: 15 },
      { date: date.toISOString(), calories: 700, protein: 40, carbs: 70, fat: 20 },
      { date: date.toISOString(), calories: 600, protein: 35, carbs: 55, fat: 18 }
    );
  }
  return logs;
}

function seedPreview() {
  memory.logs.set(PREVIEW_CLIENT.id, previewLogs());
}

function resetMemory() {
  memory.plans.clear();
  memory.branding.clear();
  memory.limits.clear();
  memory.logs.clear();
  memory.profiles.clear();
  seedPreview();
}

function setClientProfile(clientId, profile) {
  const id = String(clientId || '');
  if (!id || profile == null) {
    memory.profiles.delete(id);
    return;
  }
  memory.profiles.set(id, {
    allergies: profile.allergies == null ? [] : profile.allergies,
    dietaryPreferences: profile.dietaryPreferences == null ? [] : profile.dietaryPreferences,
  });
}

function previewSaved(clientId) {
  return memory.profiles.get(String(clientId)) || { allergies: [], dietaryPreferences: [] };
}

seedPreview();

async function userRole(userId) {
  const db = getPool();
  if (!db) return null;
  const result = await db.query('SELECT role FROM users WHERE id=$1', [userId]);
  return result.rows[0] ? result.rows[0].role : null;
}

/** Read-only: the raw users.settings for a trainer (coach plan and tier). Null with no database or no row. */
async function getUserSettings(userId) {
  const db = getPool();
  if (!db) return null;
  const result = await db.query('SELECT settings FROM users WHERE id=$1', [userId]);
  const row = result && result.rows && result.rows[0];
  return row ? row.settings : null;
}

/** Read-only: the account name for a coach share page. Null in memory mode or when no row exists. */
async function getShareCoachName(ptId) {
  const db = getPool();
  if (!db) return null;
  const result = await db.query('SELECT name FROM users WHERE id = $1', [ptId]);
  const row = result && result.rows && result.rows[0];
  return row && typeof row.name === 'string' ? row.name : null;
}

function getPool() {
  if (!process.env.DATABASE_URL) return null;
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: pgSsl(),
      connectionTimeoutMillis: 8000,
      allowExitOnIdle: true,
    });
  }
  return pool;
}

/** Tests only. Closes the coach-store pool between Jest files. */
async function endPoolForTests() {
  const p = pool;
  pool = null;
  schemaReady = null;
  if (p && typeof p.end === 'function') {
    try { await p.end(); } catch (_) { /* already closed */ }
  }
}

async function ensureTables() {
  const db = getPool();
  if (!db) return false;
  if (!schemaReady) {
    schemaReady = db.query(DDL).catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  await schemaReady;
  return true;
}

function useMemory() {
  return !process.env.DATABASE_URL;
}

function newId() {
  return crypto.randomUUID();
}

// Legacy plans carried pays<Store> flags (and a later paysSupermarket). A
// coach plan names no payer at all, so every pays* key goes, at any depth.
function dropPays(value) {
  if (Array.isArray(value)) return value.map(dropPays);
  if (!value || typeof value !== 'object') return value;
  for (const key of Object.keys(value)) {
    if (/^pays[A-Z]/.test(key)) delete value[key];
    else value[key] = dropPays(value[key]);
  }
  return value;
}

function cleanPlan(plan) {
  return dropPays(sanitizePlan(plan));
}

// Saved rows carry no store id, prices, totals, specials, catalogue or pays*
// flags. Rows saved before this change are cleaned when read back.
// The row itself is stripped too, not just row.plan: a legacy row can carry
// a top-level totalAud or pays* flag beside the plan (Elite QA #117 S2). The
// row's own updatedAt is kept (publicPlan returns it); every other banned
// price, store or catalogue key goes, and pays* goes at any depth.
function storedRow(row) {
  if (!row || typeof row !== 'object') return row;
  for (const key of Object.keys(row)) {
    if (key === 'plan') continue;
    if (/^pays[A-Z]/.test(key) || (DROP_KEYS.has(key) && key !== 'updatedAt')) delete row[key];
    else row[key] = dropPays(row[key]);
  }
  if (row.plan) row.plan = cleanPlan(row.plan);
  return row;
}

function publicPlan(row, extras) {
  return {
    id: row.id,
    ptId: row.ptId,
    clientId: row.clientId,
    clientLabel: row.clientLabel,
    status: row.status,
    token: row.token || null,
    sharePath: row.token ? `/c/${row.token}` : null,
    targets: row.targets,
    flags: row.flags,
    householdSize: row.householdSize,
    plan: cleanPlan(row && row.plan),
    sentAt: row.sentAt || null,
    viewedAt: row.viewedAt || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(extras || {}),
  };
}

const CLIENT_PROFILE_SQL = `
  SELECT u.id, u.name, prof.allergies, prof.dietary_preferences
  FROM pt_clients pc
  JOIN users u ON u.id = pc.client_id
  LEFT JOIN LATERAL (
    SELECT allergies, dietary_preferences
    FROM user_profiles
    WHERE user_id = pc.client_id
    ORDER BY id
    LIMIT 1
  ) prof ON true
  WHERE pc.pt_id = $1
    AND (pc.status IS NULL OR pc.status = 'active')
`;

function clientRow(row) {
  return {
    id: String(row.id),
    label: row.name || row.label || 'Client',
    allergies: row.allergies,
    dietaryPreferences: row.dietary_preferences,
  };
}

async function listClients(ptId) {
  if (ptId === PREVIEW_PT.id) {
    const saved = previewSaved(PREVIEW_CLIENT.id);
    return [{
      id: PREVIEW_CLIENT.id,
      label: PREVIEW_CLIENT.label,
      allergies: saved.allergies,
      dietaryPreferences: saved.dietaryPreferences,
    }];
  }
  const db = getPool();
  if (!db) return [];
  await ensureTables();
  const result = await db.query(
    `${CLIENT_PROFILE_SQL} ORDER BY pc.joined_at DESC NULLS LAST`,
    [ptId]
  );
  return result.rows.map(clientRow);
}

async function getClientSavedDiet(ptId, clientId) {
  const id = String(clientId || '');
  if (ptId === PREVIEW_PT.id) {
    if (id !== PREVIEW_CLIENT.id) return null;
    return previewSaved(id);
  }
  const db = getPool();
  if (!db || !id) return null;
  await ensureTables();
  const result = await db.query(
    `${CLIENT_PROFILE_SQL} AND pc.client_id = $2`,
    [ptId, id]
  );
  if (!result.rows.length) return null;
  return {
    allergies: result.rows[0].allergies,
    dietaryPreferences: result.rows[0].dietary_preferences,
  };
}

function previewClientRows() {
  const logged = memory.logs.get(PREVIEW_CLIENT.id) || [];
  const last = logged.length ? logged[0].date : null;
  return [{
    id: PREVIEW_CLIENT.id,
    name: PREVIEW_CLIENT.label,
    email: PREVIEW_CLIENT.email,
    created_at: new Date().toISOString(),
    status: 'active',
    phase: 'maintain',
    joined_at: new Date().toISOString(),
    meals_7d: 4,
    workouts_7d: 0,
    last_logged: last,
    last_progress: null,
    // Computed from the preview client logs so the row matches what the logs show.
    ...require('./coach-roster-metrics').computeClientMetrics(logged, {}),
  }];
}

async function getLogs(clientId) {
  if (memory.logs.has(clientId)) return memory.logs.get(clientId);
  const db = getPool();
  if (!db) return [];
  const result = await db.query(
    `SELECT date, calories, protein, carbs, fat
     FROM meal_logs
     WHERE user_id = $1 AND date > NOW() - INTERVAL '8 days'`,
    [clientId]
  );
  return result.rows;
}

async function getGateRecord(ptId) {
  if (memory.limits.has(ptId)) {
    return { id: ptId, coachClientLimit: memory.limits.get(ptId) };
  }
  const db = getPool();
  if (!db || ptId === PREVIEW_PT.id) return { id: ptId, coachClientLimit: null };
  try {
    const result = await db.query('SELECT settings FROM users WHERE id = $1', [ptId]);
    const settings = result.rows[0] && result.rows[0].settings;
    const limit = settings && Object.prototype.hasOwnProperty.call(settings, 'coachClientLimit')
      ? settings.coachClientLimit
      : null;
    return { id: ptId, coachClientLimit: limit };
  } catch (_) {
    return { id: ptId, coachClientLimit: null };
  }
}

function setClientLimit(ptId, limit) {
  if (limit == null || limit === '') memory.limits.delete(ptId);
  else memory.limits.set(ptId, limit);
}

async function getBranding(ptId) {
  if (!useMemory()) {
    try {
      await ensureTables();
      const result = await getPool().query('SELECT * FROM coach_branding WHERE pt_id = $1', [ptId]);
      const row = result.rows[0];
      if (row) {
        return {
          practiceName: row.practice_name || '',
          accent: row.accent || '#1f9d4a',
          logoDataUrl: row.logo_data_url || null,
        };
      }
    } catch (err) {
      console.warn('[coach] branding read failed:', err.message);
    }
  }
  return memory.branding.get(ptId) || { practiceName: '', accent: '#1f9d4a', logoDataUrl: null };
}

const ACCENT_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const LOGO_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const LOGO_MAX_BYTES = 350 * 1024;

function safePracticeName(value) {
  if (typeof value !== 'string') return null;
  // Strip real HTML tags (<tag ...> or </tag>), repeating so nested forms cannot reassemble.
  // Stray angle brackets used as text (a < b > c) stay as text: every page that shows a practice
  // name escapes it (textContent or escapeHtml). A < still followed by a tag-like start after the
  // loop is dropped, so no tag-shaped fragment is ever stored. Whitespace is collapsed.
  let text = value;
  for (let i = 0; i < 5; i += 1) {
    const next = text.replace(/<\/?[A-Za-z!?][^<>]*>/g, '');
    if (next === text) break;
    text = next;
  }
  text = text.replace(/<(?=\/?[A-Za-z!?])/g, '');
  const cleaned = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').replace(/\s{2,}/g, ' ').trim().slice(0, 80).trim();
  return cleaned || null;
}

function safeAccent(value) {
  return typeof value === 'string' && ACCENT_RE.test(value) ? value : null;
}

function safeLogoDataUrl(value) {
  if (typeof value !== 'string' || value.length > Math.ceil((LOGO_MAX_BYTES * 4) / 3) + 64) return null;
  const m = LOGO_RE.exec(value);
  if (!m) return null;
  const b64 = value.slice(value.indexOf(',') + 1);
  if (b64.length % 4 !== 0) return null;
  const bytes = Buffer.from(b64, 'base64');
  if (!bytes.length || bytes.length > LOGO_MAX_BYTES) return null;
  const type = m[1];
  let ok;
  if (type === 'png') {
    ok = bytes.length > 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  } else if (type === 'jpeg') {
    ok = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  } else {
    ok = bytes.length > 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
  }
  return ok ? value : null;
}

/**
 * Public, sanitised subset of a coach's branding for the invite page.
 * Returns { practiceName, accent, logoDataUrl } or null. Never throws.
 */
async function publicInviteBranding(ptId) {
  try {
    if (!ptId || !process.env.DATABASE_URL) return null;
    await ensureTables();
    const result = await getPool().query(
      'SELECT practice_name, accent, logo_data_url FROM coach_branding WHERE pt_id = $1',
      [String(ptId)]
    );
    const row = result && result.rows && result.rows[0];
    if (!row) return null;
    return {
      practiceName: safePracticeName(row.practice_name),
      accent: safeAccent(row.accent),
      logoDataUrl: safeLogoDataUrl(row.logo_data_url),
    };
  } catch (_) {
    return null;
  }
}

async function saveBranding(ptId, branding) {
  const stored = {
    practiceName: safePracticeName(branding.practiceName) || '',
    accent: branding.accent,
    logoDataUrl: branding.logoDataUrl || null,
  };
  memory.branding.set(ptId, stored);
  if (!useMemory()) {
    await ensureTables();
    await getPool().query(
      `INSERT INTO coach_branding (pt_id, practice_name, accent, logo_data_url, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (pt_id) DO UPDATE
       SET practice_name = EXCLUDED.practice_name,
           accent = EXCLUDED.accent,
           logo_data_url = EXCLUDED.logo_data_url,
           updated_at = NOW()`,
      [ptId, stored.practiceName, stored.accent, stored.logoDataUrl]
    );
  }
  return stored;
}

async function insertPlan(row) {
  storedRow(row);
  memory.plans.set(row.id, row);
  if (useMemory()) return row;
  await ensureTables();
  await getPool().query(
    `INSERT INTO coach_plans
      (id, pt_id, client_id, client_label, status, token, payload, sent_at, viewed_at, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      row.id,
      row.ptId,
      row.clientId,
      row.clientLabel,
      row.status,
      row.token,
      JSON.stringify(row),
      row.sentAt,
      row.viewedAt,
      row.createdAt,
      row.updatedAt,
    ]
  );
  return row;
}

async function writePlan(row) {
  storedRow(row);
  row.updatedAt = new Date().toISOString();
  memory.plans.set(row.id, row);
  if (useMemory()) return row;
  await ensureTables();
  await getPool().query(
    `UPDATE coach_plans
     SET status = $2, token = $3, payload = $4, sent_at = $5, viewed_at = $6, updated_at = NOW()
     WHERE id = $1`,
    [row.id, row.status, row.token, JSON.stringify(row), row.sentAt, row.viewedAt]
  );
  return row;
}

async function createPlan(row) {
  const now = new Date().toISOString();
  const stored = {
    id: newId(),
    ptId: row.ptId,
    clientId: row.clientId,
    clientLabel: row.clientLabel,
    status: 'draft',
    token: null,
    targets: row.plan.targets,
    flags: row.plan.flags,
    householdSize: row.plan.householdSize,
    plan: cleanPlan(row.plan),
    source: row.source || 'manual',
    sentAt: null,
    viewedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await insertPlan(stored);
  return stored;
}

async function listPlans(ptId) {
  if (useMemory()) {
    return [...memory.plans.values()]
      .filter((row) => row.ptId === ptId)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }
  await ensureTables();
  const result = await getPool().query(
    'SELECT payload FROM coach_plans WHERE pt_id = $1 ORDER BY created_at DESC',
    [ptId]
  );
  return result.rows.map((row) => storedRow(row.payload));
}

async function getPlan(id, ptId) {
  if (useMemory()) {
    const local = memory.plans.get(id);
    return local && local.ptId === ptId ? local : null;
  }
  const local = memory.plans.get(id);
  if (local && local.ptId === ptId) return local;
  await ensureTables();
  const result = await getPool().query(
    'SELECT payload FROM coach_plans WHERE id = $1 AND pt_id = $2',
    [id, ptId]
  );
  return result.rows[0] ? storedRow(result.rows[0].payload) : null;
}

async function getByToken(token) {
  for (const row of memory.plans.values()) {
    if (row.token === token) return row;
  }
  const db = getPool();
  if (!db) return null;
  await ensureTables();
  const result = await db.query('SELECT payload FROM coach_plans WHERE token = $1', [token]);
  return result.rows[0] ? storedRow(result.rows[0].payload) : null;
}

async function withAdherence(row) {
  const logs = row.clientId ? await getLogs(row.clientId) : [];
  const adherence = adherenceFromLogs(logs, row.targets || row.plan.targets);
  return publicPlan(row, { adherence });
}

async function markStatus(row, event) {
  const next = transitionPlanStatus(row.status, event);
  const now = new Date().toISOString();
  if (event === 'send' && row.status === 'draft') {
    row.token = crypto.randomBytes(18).toString('base64url');
    row.sentAt = now;
  }
  if (next === 'viewed' && !row.viewedAt) row.viewedAt = now;
  row.status = next;
  await writePlan(row);
  return row;
}

function limitFor(pt) {
  return resolveCoachClientLimit(pt);
}

module.exports = {
  PREVIEW_PT,
  PREVIEW_CLIENT,
  DDL,
  previewEnabled,
  previewClientRows,
  previewLogs,
  resetMemory,
  listClients,
  getClientSavedDiet,
  setClientProfile,
  getLogs,
  getGateRecord,
  setClientLimit,
  getBranding,
  saveBranding,
  publicInviteBranding,
  getUserSettings,
  safePracticeName,
  safeAccent,
  safeLogoDataUrl,
  createPlan,
  listPlans,
  getPlan,
  getByToken,
  withAdherence,
  markStatus,
  limitFor,
  publicPlan,
  endPoolForTests,
  userRole,
  getShareCoachName,
};
