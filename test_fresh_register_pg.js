'use strict';
/**
 * Register on a fresh empty Postgres schema.
 *
 * A migration used to ALTER users before the base schema existed, so the first
 * register on an empty database failed with: relation "users" does not exist.
 * Schema is created first, then the idempotent migrations.
 *
 * Needs TEST_DATABASE_URL. CI sets it (postgres service in .github/workflows/jest.yml).
 * Skipped locally when that variable is unset. Fails in CI if it is missing.
 * Uses its own schema (fresh_register_test), dropped and recreated empty, so it
 * does not touch tables other pg tests keep in public.
 * Point TEST_DATABASE_URL at a local throwaway database, for example:
 *   TEST_DATABASE_URL=postgres://fmtest:fmtest@127.0.0.1:5432/fmtest
 */
const BASE = process.env.TEST_DATABASE_URL;
if (!BASE && process.env.CI) throw new Error('test_fresh_register_pg: TEST_DATABASE_URL is required in CI');
if (BASE && /neon|supabase|amazonaws|vercel|railway|rlwy|fitmunch\.com/i.test(BASE)) {
  throw new Error('TEST_DATABASE_URL looks like a real database');
}
const SCHEMA = 'fresh_register_test';
const URL = BASE && `${BASE}${BASE.includes('?') ? '&' : '?'}options=${encodeURIComponent('-c search_path=' + SCHEMA)}`;
const maybe = URL ? describe : describe.skip;
const PREV_URL = process.env.DATABASE_URL;
const PREV_SSL = process.env.DATABASE_SSL;
if (URL) {
  process.env.DATABASE_URL = URL;
  process.env.DATABASE_SSL = '0';
}
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';

const express = require('express');
const request = require('supertest');
const { Pool } = require('pg');
const { endAppPools } = require('./test/end-app-pools');

let app;
let admin;

beforeAll(async () => {
  if (!URL) return;
  admin = new Pool({ connectionString: BASE, ssl: false });
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`CREATE SCHEMA ${SCHEMA}`);
  const missing = await admin.query(
    `SELECT to_regclass($1) AS users`,
    [`${SCHEMA}.users`]
  );
  if (missing.rows[0] && missing.rows[0].users) throw new Error('fresh schema already has users');
  app = express();
  app.use(express.json());
  app.use('/api', require('./api_server'));
});

afterAll(async () => {
  if (admin) {
    try { await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`); } catch (_) { /* already gone */ }
    await admin.end();
  }
  await endAppPools();
  if (PREV_URL === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = PREV_URL;
  if (PREV_SSL === undefined) delete process.env.DATABASE_SSL;
  else process.env.DATABASE_SSL = PREV_SSL;
});

maybe('register on a fresh database', () => {
  it('creates the account when no tables exist yet', async () => {
    const email = 'fresh-register@example.com';
    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Fresh User', email, password: 'correct-horse' });
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.user.email).toBe(email);
    const row = await admin.query(
      `SELECT email, role FROM ${SCHEMA}.users WHERE email = $1`,
      [email]
    );
    expect(row.rows).toEqual([{ email, role: 'client' }]);
    const again = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Fresh User', email, password: 'correct-horse' });
    expect(again.status).toBe(409);
    const second = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Second User', email: 'fresh-register-2@example.com', password: 'correct-horse' });
    expect(second.status).toBe(201);
  }, 30000);
});
