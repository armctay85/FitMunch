'use strict';

/**
 * /api/commitments: commitment programs, manual session log, Training streak
 * and the client's coach-sharing consent. Free for every signed-in user (no tier
 * check). Mounted in server.js. See docs/streaks-a1-design.md.
 *
 * Auth: Bearer session token (lib/session-token.js), no preview tokens. The user
 * id always comes from the token. A token for a deleted account gets 401.
 */

const express = require('express');
const { verifySessionToken } = require('./session-token');
const R = require('./commitments-rules');
const S = require('./commitments-service');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GENERIC = 'Something went wrong. Please try again.';

function err(res, status, code, message) {
  return res.status(status).json({ success: false, error: message, code });
}

async function withTxn(pool, fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    try { await c.query('ROLLBACK'); } catch (_) { /* connection already gone */ }
    throw e;
  } finally {
    c.release();
  }
}

function createCommitmentsRouter({ getPool, getJwtSecret, now = () => Date.now(), ensureSchema = null }) {
  const r = express.Router();
  r.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  let schemaReady = null;
  async function schema() {
    if (!ensureSchema) return;
    if (!schemaReady) schemaReady = Promise.resolve().then(ensureSchema).catch(() => { schemaReady = null; });
    await schemaReady;
  }

  function authed(req, res) {
    const h = req.headers.authorization;
    if (typeof h !== 'string' || !h.startsWith('Bearer ')) { err(res, 401, 'unauthorised', 'Sign in to continue.'); return null; }
    try {
      const d = verifySessionToken(h.slice(7), getJwtSecret());
      if (d.preview || typeof d.userId !== 'string' || !UUID_RE.test(d.userId)) throw new Error('not a session');
      return d.userId;
    } catch (_) {
      err(res, 401, 'unauthorised', 'Sign in to continue.');
      return null;
    }
  }

  /** Runs fn(db, userId, nowMs) in a transaction with the user row locked. Sends the response. */
  function handler(fn) {
    return async (req, res) => {
      const userId = authed(req, res);
      if (!userId) return;
      try {
        await schema();
        const nowMs = now();
        const out = await withTxn(getPool(), async (db) => {
          const u = await S.lockUser(db, userId);
          if (!u) throw new S.CommitmentError(401, 'unauthorised', 'Sign in to continue.');
          return fn(db, userId, nowMs, req);
        });
        return res.status(out.status || 200).json(out.body);
      } catch (e) {
        if (e instanceof S.CommitmentError) return err(res, e.status, e.code, e.message);
        console.error('[commitments]', e && e.code ? e.code : 'error');
        return err(res, 500, 'server_error', GENERIC);
      }
    };
  }

  function uuidParam(req, res, name) {
    if (!UUID_RE.test(req.params[name] || '')) { err(res, 400, 'invalid_id', 'Invalid id.'); return false; }
    return true;
  }

  r.get('/current', handler(async (db, userId, nowMs) => ({ body: await S.summary(db, userId, nowMs) })));

  r.post('/', (req, res, next) => {
    const v = R.validateCreate(req.body);
    if (!v.ok) { if (!authed(req, res)) return; return err(res, 400, v.code, v.error); }
    req.commitInput = v.value;
    next();
  }, handler(async (db, userId, nowMs, req) => {
    await S.createProgram(db, userId, req.commitInput, nowMs);
    return { status: 201, body: await S.summary(db, userId, nowMs) };
  }));

  // Session routes are declared before /:id so "sessions" is never read as an id.
  r.post('/sessions', (req, res, next) => {
    if (!authed(req, res)) return;
    const key = R.validateIdempotencyKey(req.headers['idempotency-key']);
    if (!key) return err(res, 400, 'invalid_idempotency_key', 'Send an Idempotency-Key header of 8 to 128 letters, digits or _ . : -.');
    const v = R.validateSessionBody(req.body);
    if (!v.ok) return err(res, 400, v.code, v.error);
    req.commitKey = key;
    req.commitInput = v.value;
    next();
  }, handler(async (db, userId, nowMs, req) => {
    const added = await S.addSession(db, userId, req.commitKey, req.commitInput, nowMs);
    const body = await S.summary(db, userId, nowMs);
    body.sessionId = added.sessionId;
    body.replayed = added.replayed;
    return { status: added.replayed ? 200 : 201, body };
  }));

  r.delete('/sessions/:id', (req, res, next) => {
    if (!authed(req, res)) return;
    if (!uuidParam(req, res, 'id')) return;
    next();
  }, handler(async (db, userId, nowMs, req) => {
    await S.deleteSession(db, userId, req.params.id);
    return { body: await S.summary(db, userId, nowMs) };
  }));

  r.get('/shares', handler(async (db, userId) => ({ body: { success: true, shares: await S.listShares(db, userId) } })));

  r.put('/shares/:coachId', (req, res, next) => {
    if (!authed(req, res)) return;
    if (!uuidParam(req, res, 'coachId')) return;
    next();
  }, handler(async (db, userId, nowMs, req) => ({ body: { success: true, share: await S.grantShare(db, userId, req.params.coachId) } })));

  r.delete('/shares/:coachId', (req, res, next) => {
    if (!authed(req, res)) return;
    if (!uuidParam(req, res, 'coachId')) return;
    next();
  }, handler(async (db, userId, nowMs, req) => ({ body: { success: true, share: await S.revokeShare(db, userId, req.params.coachId) } })));

  r.patch('/:id', (req, res, next) => {
    if (!authed(req, res)) return;
    if (!uuidParam(req, res, 'id')) return;
    const v = R.validatePatch(req.body);
    if (!v.ok) return err(res, 400, v.code, v.error);
    req.commitInput = v.value;
    next();
  }, handler(async (db, userId, nowMs, req) => {
    const a = req.commitInput;
    if (a.action === 'target') await S.setTarget(db, userId, req.params.id, a.sessionsPerWeek, nowMs);
    else if (a.action === 'pause') await S.pause(db, userId, req.params.id, a, nowMs);
    else await S.cancelPause(db, userId, req.params.id, nowMs);
    return { body: await S.summary(db, userId, nowMs) };
  }));

  r.post('/:id/end', (req, res, next) => {
    if (!authed(req, res)) return;
    if (!uuidParam(req, res, 'id')) return;
    next();
  }, handler(async (db, userId, nowMs, req) => {
    await S.endProgram(db, userId, req.params.id, nowMs);
    return { body: await S.summary(db, userId, nowMs) };
  }));

  return r;
}

module.exports = { createCommitmentsRouter };
