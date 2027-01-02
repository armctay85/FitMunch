'use strict';

const fs = require('fs');
const path = require('path');
const { FEATURES, allFields } = require('./lib/ai-disclosure-manifest');

const ROOT = __dirname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function promptLabels() {
  const labels = new Set();
  for (const f of ['api_server.js', 'meal-planner.js']) {
    for (const m of read(f).matchAll(/(?:lines\.push\(|put\()\s*[`']([A-Z][A-Za-z ]{2,40}): /g)) labels.add(m[1].trim());
    for (const m of read(f).matchAll(/^\s*`([A-Z][A-Za-z ]{2,40}): /gm)) labels.add(m[1].trim());
  }
  return [...labels];
}

describe('AI disclosure manifest', () => {
  it('lists every prompt label the AI routes add', () => {
    const listed = new Set(allFields());
    const missing = promptLabels().filter((label) => !listed.has(label));
    expect(promptLabels().length).toBeGreaterThan(3);
    expect(missing).toEqual([]);
  });

  it('names allergies and workout-plan body fields', () => {
    expect(FEATURES.coach_chat).toContain('Allergies');
    expect(FEATURES.meal_plan).toContain('Allergies');
    expect(FEATURES.workout_plan).toEqual(expect.arrayContaining(['Age', 'Height cm', 'Weight kg', 'Sex']));
  });
});
