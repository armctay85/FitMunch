'use strict';
/**
 * Coach weekly brief: brief-only opt-out setter (WIL-45).
 * GET/PUT /api/coach/brief-preferences. Only the brief-only flag is touched. The global
 * unsubscribed, suppressed, bounced and complained flags are never read or written here.
 * Sending stays hard-locked in dry run (see lib/coach-weekly-brief.js). No network calls.
 */
const express = require('express');
const { coachBriefOptOutScope } = require('./coach-weekly-brief');

// One atomic UPDATE: merge into settings without clobbering other keys, set the canonical
// key, and clear both legacy aliases so false truly re-enables brief eligibility.
const UPDATE_SQL = `UPDATE users SET settings = (
  SELECT CASE WHEN jsonb_typeof(m.b -> 'email') = 'object'
              THEN jsonb_set(m.b, '{email}', (m.b -> 'email') - 'coachBriefOptOut')
              ELSE m.b END
  FROM (
    SELECT ((CASE WHEN jsonb_typeof(COALESCE(users.settings, '{}'::jsonb)) = 'object'
                  THEN COALESCE(users.settings, '{}'::jsonb) ELSE '{}'::jsonb END)
            - 'coach_brief_opt_out')
           || jsonb_build_object('coachBriefOptOut', $2::boolean) AS b
  ) m
) WHERE id = $1 RETURNING id`;

function createCoachBriefPrefsRouter({ requireAuthUser, getPool }) {
  const r = express.Router();
  r.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  function authed(req, res) {
    try {
      const decoded = requireAuthUser(req);
      // A real session only: no preview token and no token minted for another purpose (p claim).
      if (decoded && typeof decoded.userId === 'string' && decoded.userId && !decoded.preview && !decoded.p) return decoded;
    } catch (_) { /* fall through */ }
    res.status(401).json({ error: 'Authentication required.' });
    return null;
  }

  r.get('/brief-preferences', async (req, res) => {
    const decoded = authed(req, res);
    if (!decoded) return;
    try {
      const out = await getPool().query('SELECT settings FROM users WHERE id = $1', [decoded.userId]);
      // A valid token for a missing or deleted account is not a session.
      if (!out.rows || !out.rows[0]) return res.status(401).json({ error: 'Authentication required.' });
      const settings = out.rows[0].settings;
      return res.json({ coachBriefOptOut: !!coachBriefOptOutScope({ settings }), dryRun: true });
    } catch (_) {
      return res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  });

  r.put('/brief-preferences', async (req, res) => {
    const decoded = authed(req, res);
    if (!decoded) return;
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.coachBriefOptOut !== 'boolean') {
      return res.status(400).json({ error: 'coachBriefOptOut must be true or false.' });
    }
    try {
      const out = await getPool().query(UPDATE_SQL, [decoded.userId, body.coachBriefOptOut]);
      if (!out.rows || !out.rows[0]) return res.status(401).json({ error: 'Authentication required.' });
      return res.json({ ok: true, coachBriefOptOut: body.coachBriefOptOut, dryRun: true });
    } catch (_) {
      return res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  });

  return r;
}

module.exports = { createCoachBriefPrefsRouter, UPDATE_SQL };
