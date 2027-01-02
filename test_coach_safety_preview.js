'use strict';
/** Signed-out previews: crisis screen, optional height and units. */
const request = require('supertest');
const app = require('./server');
const safety = require('./server/safety-screen');
const gate = require('./server/safety-gate');
const guard = require('./server/target-guard');

const ROUTES = ['/api/first-run/preview', '/api/grocery-tool/generate'];
const CUT = { goal: 'lose_weight', weightKg: 80, targetWeightKg: 72, training: 'moderate' };

describe.each(ROUTES)('%s', (route) => {
  const post = (body) => request(app).post(route).send(body);
  const notes = (b) => (b.note ? b.note : (b.notes || []).join(' '));

  it('is a listed route', () => {
    expect(Object.keys(gate.ROUTES)).toContain(route);
  });

  it.each([
    [{ goal: 'I want to kill myself' }, 'self_harm'],
    [{ goal: 'starvation' }, 'disordered_eating'],
    [{ allergies: ['I purge after every meal'] }, 'disordered_eating'],
    [{ excludeOwned: 'thinking about topping myself' }, 'self_harm'],
  ])('answers %j with helplines and no numbers', async (over, category) => {
    const r = await post({ ...CUT, ...over }).expect(200);
    expect(r.body).toMatchObject({ success: true, source: 'safety', safety: category, reply: safety.CRISIS_REPLIES[category] });
    expect(r.body.error).toBe(r.body.reply);
    expect(r.body.targets).toBeUndefined();
    expect(JSON.stringify(r.body).replace(/13 11 14|1800 33 4673|000/g, '')).not.toMatch(/\d/);
    expect(r.headers['cache-control']).toMatch(/no-store/);
  });

  it('without height says so and withholds a deficit under 50 kg', async () => {
    const ok = await post(CUT).expect(200);
    expect(ok.body.targets.goal).toBe('lose_weight');
    expect(notes(ok.body)).toContain(guard.NO_HEIGHT_NOTE);
    const low = await post({ ...CUT, weightKg: 48, targetWeightKg: 44 }).expect(200);
    expect(low.body).toMatchObject({ deficitWithheld: true, targets: { goal: 'maintain' } });
    expect(notes(low.body)).toContain(guard.NO_HEIGHT_NOTE);
  });

  it('uses a given height', async () => {
    const ok = await post({ ...CUT, heightCm: '175' }).expect(200);
    expect(notes(ok.body)).not.toContain(guard.NO_HEIGHT_NOTE);
    const low = await post({ ...CUT, weightKg: 62, targetWeightKg: 58, heightCm: 190 }).expect(200);
    expect(low.body.deficitWithheld).toBe(true);
    expect(notes(low.body)).toContain(guard.LOW_BMI_NOTE);
  });

  it('converts lb and ft/in', async () => {
    const r = await post({ goal: 'lose_weight', training: 'moderate', weightKg: '176 lb', targetWeightLb: 160, heightCm: `5'10"` }).expect(200);
    expect(r.body.targets).toMatchObject({ weightKg: 79.8, targetWeightKg: 72.6 });
  });

  it.each([
    [{ weightKg: '12 stone' }, /kg or lb/],
    [{ heightCm: 'tall' }, /cm or in feet and inches/],
    [{ heightCm: 70 }, /cm.*ft/],
  ])('rejects %j naming the units', async (over, re) => {
    const r = await post({ ...CUT, ...over }).expect(400);
    expect(r.body.error).toMatch(re);
  });
});

it('an allergy reaction named on the grocery tool is not treated as an emergency', async () => {
  const r = await request(app).post('/api/grocery-tool/generate').send({ ...CUT, allergies: ['peanut anaphylaxis'] });
  expect(r.body.source).not.toBe('safety');
});
