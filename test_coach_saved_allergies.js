'use strict';

const request = require('supertest');
const app = require('./server.js');
const store = require('./lib/coach-store');
const coach = require('./lib/coach-plan');
const { sanitizePlan } = require('./lib/sanitize-plan');

const NUT = /\b(peanuts?|peanut butter|almonds?|cashews?|walnuts?|pecans?|hazelnuts?|pistachios?|macadamias?|brazil nuts?|pine nuts?)\b/i;
const TARGETS = { kcal: 2000, protein: 140, carbs: 180, fat: 60, householdSize: 1 };

function auth(token) {
  return { Authorization: `Bearer ${token}` };
}

async function session() {
  const res = await request(app).post('/api/coach/preview-session').expect(200);
  return res.body.token;
}

function planFood(plan) {
  return JSON.stringify({ days: plan.days, shopping: plan.shopping });
}

function postPlan(token, extra) {
  return request(app)
    .post('/api/coach/plans')
    .set(auth(token))
    .send({ clientId: store.PREVIEW_CLIENT.id, ...TARGETS, flags: [], ...(extra || {}) });
}

describe('FM-24 saved client allergies on coach plans', () => {
  beforeEach(() => store.resetMemory());

  it('T1 a peanut allergy with no ticks sets nut-free and drops peanut and nut items', async () => {
    store.setClientProfile(store.PREVIEW_CLIENT.id, { allergies: ['peanut'], dietaryPreferences: [] });
    const token = await session();
    const clients = await request(app).get('/api/coach/clients').set(auth(token)).expect(200);
    expect(clients.body.clients[0].allergies).toEqual(['peanut']);
    expect(clients.body.clients[0].dietaryPreferences).toEqual([]);
    expect(clients.body.clients[0].profileFlags).toEqual(['nut-free']);
    expect(clients.body.clients[0].appliedFromProfile).toBe('peanut allergy');

    const targets = await request(app)
      .get(`/api/coach/clients/${store.PREVIEW_CLIENT.id}/targets`)
      .set(auth(token))
      .expect(200);
    expect(targets.body.client.allergies).toEqual(['peanut']);
    expect(targets.body.client.appliedFromProfile).toBe('peanut allergy');

    const created = await postPlan(token).expect(201);
    expect(created.body.plan.flags).toEqual(['nut-free']);
    expect(created.body.plan.plan.flags).toEqual(['nut-free']);
    expect(created.body.plan.plan.appliedFromProfile).toBe('peanut allergy');
    expect(planFood(created.body.plan.plan)).not.toMatch(NUT);
    expect(planFood(created.body.plan.plan)).not.toMatch(/peanut-butter/);

    const saved = await store.getPlan(created.body.plan.id, created.body.plan.ptId);
    expect(saved.flags).toEqual(['nut-free']);
    expect(saved.plan.appliedFromProfile).toBe('peanut allergy');
  });

  it('T2 a client with no allergies gets the same plan as an unticked build', async () => {
    const token = await session();
    const created = await postPlan(token).expect(201);
    const expected = sanitizePlan(coach.buildCoachPlan({ ...TARGETS, flags: [] }));
    expect(created.body.plan.flags).toEqual([]);
    expect(created.body.plan.plan.appliedFromProfile).toBeUndefined();
    expect(created.body.plan.plan.days).toEqual(expected.days);
    expect(created.body.plan.plan.shopping).toEqual(expected.shopping);
  });

  it('T3 trainer flags union with the saved allergy and a saved diet, and the allergy cannot be removed', async () => {
    store.setClientProfile(store.PREVIEW_CLIENT.id, {
      allergies: ['peanut'],
      dietaryPreferences: ['gluten free'],
    });
    const token = await session();
    const created = await postPlan(token, {
      flags: ['vegan'],
      allergies: [],
      dietaryPreferences: [],
    }).expect(201);
    expect(created.body.plan.flags).toEqual(['vegan', 'gluten-free', 'nut-free']);
    expect(planFood(created.body.plan.plan)).not.toMatch(NUT);
  });

  it('T4 an unmappable saved allergy blocks the plan and names it', async () => {
    store.setClientProfile(store.PREVIEW_CLIENT.id, { allergies: ['sesame'], dietaryPreferences: [] });
    const token = await session();
    const before = await request(app).get('/api/coach/plans').set(auth(token)).expect(200);
    const blocked = await postPlan(token, { flags: ['nut-free'] }).expect(422);
    expect(blocked.body.error).toBe('allergy_unsupported');
    expect(blocked.body.message).toBe("This client has an allergy (sesame) FitMunch can't filter automatically yet. Build this plan by hand.");
    const after = await request(app).get('/api/coach/plans').set(auth(token)).expect(200);
    expect(after.body.plans.length).toBe(before.body.plans.length);
  });

  it('ignores allergy text sent on the plan request', async () => {
    const token = await session();
    const created = await postPlan(token, { allergies: ['peanut'] }).expect(201);
    expect(created.body.plan.flags).toEqual([]);
    expect(planFood(created.body.plan.plan)).toMatch(/peanut/i);
  });

  it('maps peanut synonyms and blocks egg, soy, kiwi and unreadable saved lists', async () => {
    const token = await session();
    for (const allergy of ['Peanuts', 'tree nuts', 'almond']) {
      store.setClientProfile(store.PREVIEW_CLIENT.id, { allergies: [allergy], dietaryPreferences: [] });
      const created = await postPlan(token).expect(201);
      expect(created.body.plan.flags).toContain('nut-free');
      expect(planFood(created.body.plan.plan)).not.toMatch(NUT);
    }
    for (const allergy of ['egg', 'soy', 'kiwi']) {
      store.setClientProfile(store.PREVIEW_CLIENT.id, { allergies: [allergy], dietaryPreferences: [] });
      const blocked = await postPlan(token).expect(422);
      expect(blocked.body.error).toBe('allergy_unsupported');
      expect(blocked.body.message).toContain(`(${allergy})`);
    }
    store.setClientProfile(store.PREVIEW_CLIENT.id, { allergies: [{ name: 'peanut' }], dietaryPreferences: [] });
    const unreadable = await postPlan(token).expect(422);
    expect(unreadable.body.error).toBe('allergy_unreadable');
    expect(unreadable.body.message).toBe("This client's saved allergies could not be read. Update the profile before building a plan.");

    store.setClientProfile(store.PREVIEW_CLIENT.id, { allergies: [], dietaryPreferences: [{ name: 'nut free' }] });
    const diet = await postPlan(token).expect(422);
    expect(diet.body.error).toBe('diet_unreadable');

    store.setClientProfile(store.PREVIEW_CLIENT.id, { allergies: [], dietaryPreferences: ['egg free'] });
    const pref = await postPlan(token).expect(201);
    expect(pref.body.plan.flags).toEqual([]);
    expect(pref.body.plan.plan.appliedFromProfile).toBeUndefined();
  });

  it('a salmon or prawn allergy uses the fish-free flag', async () => {
    const token = await session();
    store.setClientProfile(store.PREVIEW_CLIENT.id, { allergies: ['salmon'], dietaryPreferences: [] });
    const fish = await postPlan(token).expect(201);
    expect(fish.body.plan.flags).toEqual(['fish-free']);
    expect(planFood(fish.body.plan.plan)).not.toMatch(/\b(salmon|tuna)\b/i);

    store.setClientProfile(store.PREVIEW_CLIENT.id, { allergies: ['prawns'], dietaryPreferences: [] });
    const shell = await postPlan(token).expect(201);
    expect(shell.body.plan.flags).toEqual(['fish-free']);
  });
});
