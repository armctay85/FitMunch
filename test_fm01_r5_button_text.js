'use strict';
/** FM-01 r5 r2: the Generate button shows the credit text only when the server reports the job flow is on. */
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, 'public', 'app.html'), 'utf8');

function applyFn() {
  const m = /function mealApplyJobsFlag\(r\) \{[\s\S]*?\n\}\n/.exec(html);
  if (!m) throw new Error('mealApplyJobsFlag missing');
  return m[0];
}
function run(reply) {
  const btn = { textContent: '✨ Generate my meal plan →' };
  const document = { getElementById: (id) => (id === 'mp-gen-btn' ? btn : null) };
  new Function('document', applyFn() + '; mealApplyJobsFlag(' + JSON.stringify(reply) + ');')(document);
  return btn.textContent;
}

describe('Generate button text by FM_MEAL_JOBS state', () => {
  it('markup is identical to main (no credit text)', () => {
    expect(html).toMatch(/id="mp-gen-btn"[^>]*>\s*✨ Generate my meal plan →\s*<\/button>/);
    expect(html).not.toMatch(/\(1 credit\)/);
  });
  it('flag off: button text unchanged', () => {
    expect(run({ success: true, current: false, jobs: false })).toBe('✨ Generate my meal plan →');
    expect(run({ success: true, current: false })).toBe('✨ Generate my meal plan →');
    expect(run(null)).toBe('✨ Generate my meal plan →');
  });
  it('flag on: reads (1 credit/week)', () => {
    expect(run({ success: true, current: false, jobs: true }).trim()).toBe('✨ Generate my meal plan (1 credit/week) →');
  });
  it('server reports the flag in every jobs/current reply', () => {
    const src = fs.readFileSync(path.join(__dirname, 'meal-planner.js'), 'utf8');
    expect(src).toMatch(/current: false, jobs: false/);
    expect(src).toMatch(/current: false, jobs: true/);
    expect(src).toMatch(/current: true, jobs: true/);
  });
});
