'use strict';
const fs = require('fs');
const path = require('path');
const { safePracticeName } = require('./lib/coach-store');
const read = (r) => fs.readFileSync(path.join(__dirname, r), 'utf8');

describe('fm-ff5 coach practice name', () => {
  test('branding form is outside the plan result and visible without a plan', () => {
    const js = read('public/js/fm-coach.js');
    const resultAt = js.indexOf('<section id="coach-result"');
    const brandAt = js.indexOf('id="coach-brand"');
    expect(brandAt).toBeGreaterThan(-1);
    expect(brandAt).toBeLessThan(resultAt);
    expect(js).toMatch(/\$\('coach-brand'\)\.hidden = false/);
    expect(js).toMatch(/\/api\/coach\/branding'?,? ?\{\s*method: 'PUT'/);
  });
  test('stray angle brackets stay as text (escaped on render)', () => {
    expect(safePracticeName('a < b > c')).toBe('a < b > c');
  });
  test('real tags are stripped', () => {
    expect(safePracticeName('<b>x</b><script>y</script>')).toBe('xy');
    expect(safePracticeName('<<b>script>z')).not.toMatch(/[<>]/);
  });
});

describe('fm-ff5 pricing short desktop hero', () => {
  test('short desktop viewports narrow the hero image without a crop height', () => {
    const html = read('public/pricing.html');
    expect(html).toMatch(/@media\(min-width:861px\) and \(max-height:800px\)\{\s*\.pr-hero \.hero-food\{width:46%;height:auto\}/);
  });
});
