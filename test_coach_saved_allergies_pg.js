'use strict';

/**
 * FM-24 against real Postgres. The coach reads allergies and dietary_preferences
 * only through a roster-bound query. Another coach gets 403 and no allergy text.
 *
 * Needs TEST_DATABASE_URL (CI runs a postgres service). Skipped locally
 * without it. Fails in CI if it is missing. Resets the public schema, so
 * never point it at a real database.
 */
const URL = process.env.TEST_DATABASE_URL;
if (!URL && process.env.CI) throw new Error('test_coach_saved_allergies_pg: TEST_DATABASE_URL is required in CI');
if (URL && /neon|supabase|amazonaws|vercel|fitmunch\.com/i.test(URL)) {
  throw new Error('TEST_DATABASE_URL looks like a real database');
}
const maybe = URL ? describe : describe.skip;
if (URL) {
  process.env.DATABASE_URL = URL;
  process.env.DATABASE_SSL = '0';
}

const PT_A = '00000000-0000-4000-8000-00000000d0a1';
const PT_B = '00000000-0000-4000-8000-00000000d0b1';
const PEANUT = '00000000-0000-4000-8000-00000000d0c1';
const PLAIN = '00000000-0000-4000-8000-00000000d0c2';
const SECRET = '00000000-0000-4000-8000-00000000d0c3';
const SECRET_ALLERGY = 'quinceseed';
const TARGETS = { kcal: 2000, protein: 140, carbs: 180, fat: 60, householdSize: 1 };
const NUT = /\b(peanuts?|peanut butter|almonds?|cashews?|walnuts?|pecans?|hazelnuts?|pistachios?|macadamias?|brazil nuts?|pine nuts?)\b/i;

let pool;
let app;
let request;
let sign;

function food(plan) {
  return JSON.stringify({ days: plan.days, shopping: plan.shopping });
}

async function seed() {
  await pool.query('truncate coach_plans, user_profiles, pt_clients, users restart identity cascade');
  await pool.query(
    `insert into users (id, email, name, password_hash, role) values
      ($1, 'coach-a@example.test', 'Coach A', 'x', 'pt'),
      ($2, 'coach-b@example.test', 'Coach B', 'x', 'pt'),
      ($3, 'peanut@example.test', 'Peanut Client', 'x', 'client'),
      ($4, 'plain@example.test', 'Plain Client', 'x', 'client'),
      ($5, 'secret@example.test', 'Secret Client', 'x', 'client')`,
    [PT_A, PT_B, PEANUT, PLAIN, SECRET]
  );
  await pool.query(
    `insert into pt_clients (pt_id, client_id, status) values
      ($1, $3, 'active'),
      ($1, $4, 'active'),
      ($2, $5, 'active')`,
    [PT_A, PT_B, PEANUT, PLAIN, SECRET]
  );
  await pool.query(
    `insert into user_profiles (user_id, allergies, dietary_preferences) values
      ($1, $2::jsonb, $3::jsonb),
      ($4, '[]'::jsonb, '[]'::jsonb),
      ($5, $6::jsonb, '[]'::jsonb)`,
    [PEANUT, JSON.stringify(['peanut']), JSON.stringify(['gluten free']), PLAIN, SECRET, JSON.stringify([SECRET_ALLERGY])]
  );
}

beforeAll(async () => {
  if (!URL) return;
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: URL });
  await pool.query('drop schema if exists public cascade; create schema public;');
  await pool.query(require('./lib/db-migrate').DDL);
  await pool.query(require('./lib/coach-store').DDL);
  request = require('supertest');
  const jwt = require('jsonwebtoken');
  const { jwtSecret } = require('./lib/fitmunch-checkout');
  sign = (userId) => `Bearer ${jwt.sign({ userId, role: 'pt' }, jwtSecret())}`;
  app = require('./server.js');
  await require('./lib/db-migrate').ensureSchema();
}, 60000);

beforeEach(async () => {
  if (!URL) return;
  require('./lib/coach-store').resetMemory();
  await seed();
});

afterAll(async () => {
  if (!pool) return;
  const store = require('./lib/coach-store');
  if (store.endPoolForTests) await store.endPoolForTests();
  await pool.end();
});

maybe('FM-24 coach saved allergies (real Postgres)', () => {
  it('reads the saved peanut allergy from user_profiles and applies nut-free', async () => {
    const stored = await pool.query('select allergies, dietary_preferences from user_profiles where user_id = $1', [PEANUT]);
    expect(stored.rows[0].allergies).toEqual(['peanut']);
    expect(stored.rows[0].dietary_preferences).toEqual(['gluten free']);

    const clients = await request(app).get('/api/coach/clients').set('Authorization', sign(PT_A)).expect(200);
    const peanut = clients.body.clients.find((client) => client.id === PEANUT);
    expect(peanut.allergies).toEqual(['peanut']);
    expect(peanut.dietaryPreferences).toEqual(['gluten free']);
    expect(peanut.appliedFromProfile).toBe('peanut allergy');
    expect(peanut.profileFlags).toEqual(['gluten-free', 'nut-free']);

    const targets = await request(app)
      .get(`/api/coach/clients/${PEANUT}/targets`)
      .set('Authorization', sign(PT_A))
      .expect(200);
    expect(targets.body.client.allergies).toEqual(['peanut']);

    const created = await request(app)
      .post('/api/coach/plans')
      .set('Authorization', sign(PT_A))
      .send({ clientId: PEANUT, ...TARGETS, flags: [] })
      .expect(201);
    expect(created.body.plan.flags).toEqual(['gluten-free', 'nut-free']);
    expect(created.body.plan.plan.appliedFromProfile).toBe('peanut allergy');
    expect(food(created.body.plan.plan)).not.toMatch(NUT);

    const plain = await request(app)
      .post('/api/coach/plans')
      .set('Authorization', sign(PT_A))
      .send({ clientId: PLAIN, ...TARGETS, flags: [] })
      .expect(201);
    expect(plain.body.plan.flags).toEqual([]);
    expect(plain.body.plan.plan.appliedFromProfile).toBeUndefined();
    expect(food(plain.body.plan.plan)).toMatch(/peanut/i);
  });

  it('T5 another coach cannot read the saved allergy', async () => {
    const list = await request(app).get('/api/coach/clients').set('Authorization', sign(PT_A)).expect(200);
    expect(JSON.stringify(list.body)).not.toContain(SECRET_ALLERGY);
    expect(list.body.clients.map((client) => client.id)).not.toContain(SECRET);

    const targets = await request(app)
      .get(`/api/coach/clients/${SECRET}/targets`)
      .set('Authorization', sign(PT_A))
      .expect(403);
    expect(targets.body.error).toBe('not_your_client');
    expect(JSON.stringify(targets.body)).not.toContain(SECRET_ALLERGY);

    const posted = await request(app)
      .post('/api/coach/plans')
      .set('Authorization', sign(PT_A))
      .send({ clientId: SECRET, ...TARGETS, flags: [], allergies: [SECRET_ALLERGY] })
      .expect(403);
    expect(posted.body.error).toBe('not_your_client');
    expect(JSON.stringify(posted.body)).not.toContain(SECRET_ALLERGY);

    const owner = await request(app).get('/api/coach/clients').set('Authorization', sign(PT_B)).expect(200);
    expect(owner.body.clients.map((client) => client.id)).toEqual([SECRET]);
    expect(owner.body.clients[0].allergies).toEqual([SECRET_ALLERGY]);
  });
});
