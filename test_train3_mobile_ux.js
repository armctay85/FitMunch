const fs = require('fs');
const path = require('path');
const app = fs.readFileSync(path.join(__dirname, 'public', 'app.html'), 'utf8');

describe('Train 3 mobile and UX polish (static)', () => {
  test('1: inputs, selects and textareas are 16px inside the 767px media query', () => {
    const start = app.indexOf('@media (max-width: 767px) {');
    expect(start).toBeGreaterThan(-1);
    const block = app.slice(start, start + 600);
    expect(block).toMatch(/input,select,textarea[^{]*\{font-size:16px!important\}/);
  });

  test('1b: goal and days stack from 361px to 480px so the 16px Days to plan select is not clipped', () => {
    expect(app).toMatch(/@media\(min-width:361px\) and \(max-width:480px\)\{#mp-generator \.mp-gen-grid\{grid-template-columns:1fr!important\}/);
    expect(app).toMatch(/@media\(max-width:360px\)\{#mp-generator \.mp-gen-grid\{grid-template-columns:1fr!important\}/);
    expect(app).toMatch(/@media \(max-width: 767px\) \{[\s\S]{0,600}input,select,textarea[^{]*\{font-size:16px!important\}/);
  });

  test('2: body base text is at least 14px', () => {
    const m = app.match(/\nbody\{[^}]*font-size:(\d+)px/);
    expect(m).not.toBeNull();
    expect(Number(m[1])).toBeGreaterThanOrEqual(14);
  });

  test('3: nav() sets a per-view document.title with the brand', () => {
    expect(app).toMatch(/'meal-plans':'Meal Planner'/);
    expect(app).toMatch(/'portal-home':'Home'/);
    expect(app).toContain("t + ' | FitMunch'");
    expect(app).toContain("'FitMunch - Your AI Health Partner'");
    const navBody = app.slice(app.indexOf('function nav(id) {'), app.indexOf('// ── MODAL HELPERS'));
    expect(navBody).toContain('setDocTitle(id);');
    const titles = app.slice(app.indexOf('const VIEW_TITLES'), app.indexOf('function nav(id) {'));
    expect(titles).not.toMatch(new RegExp('[' + String.fromCharCode(0x2013) + String.fromCharCode(0x2014) + ']'));
    expect(titles).toContain("'client-detail':'Client Detail'");
  });

  test('3b: ordinary buttons are at least 14px', () => {
    expect(app).toMatch(/\n\.btn\{[^}]*font-size:\.875rem/);
    expect(app).toMatch(/\n\.nav-btn\{[^}]*font-size:\.875rem/);
    const px = (v) => (/rem$/.test(v) ? parseFloat(v) * 16 : parseFloat(v));
    for (const sel of ['.btn-sm', '.mob-nav-btn', '.sb-item', '.mob-more-btn']) {
      const esc = sel.replace(/[.]/g, '\\.');
      const m = app.match(new RegExp('\\n' + esc + '\\s*\\{[^}]*?font-size:\\s*([\\d.]+(?:rem|px))'));
      expect(m).not.toBeNull();
      expect(px(m[1])).toBeGreaterThanOrEqual(14);
    }
    const inline = app.split('\n').filter((l) => /class="[^"]*\bbtn-sm\b[^"]*"[^>]*style="[^"]*font-size:/.test(l));
    for (const l of inline) {
      for (const m of l.matchAll(/class="[^"]*\bbtn-sm\b[^"]*"[^>]*style="([^"]*)"/g)) {
        const f = m[1].match(/font-size:\s*([\d.]+)(rem|px)/);
        if (f) expect(px(f[1] + f[2])).toBeGreaterThanOrEqual(14);
      }
    }
  });

  test('4: Trainer nav is hidden by default and only shown for role pt', () => {
    for (const id of ['sb-trainer-label', 'nav-dashboard', 'nav-clients', 'nav-coach']) {
      expect(app).toMatch(new RegExp('id="' + id + '" hidden'));
    }
    expect(app).toContain('.sb-item[hidden],.sb-section-label[hidden]{display:none!important}');
    expect(app).toContain("applyTrainerNav(S.role === 'pt');");
    expect(app).toMatch(/el\.hidden = !isCoach/);
    // buttons and routes still exist
    expect(app).toContain("onclick=\"nav('dashboard')\"");
    expect(app).toContain("onclick=\"nav('clients')\"");
    expect(app).toContain("id:'coach-plans'");
    // mobile More drawer filters coach-only entries for non-coaches
    expect(app).toMatch(/S\.role === 'pt' \? ptMore : ptMore\.filter\(/);
    expect(app).toContain("['dashboard', 'clients', 'coach-plans']");
  });

  test('5: Meal Planner loading copy says up to 45 seconds; workout copy unchanged', () => {
    const mp = app.slice(app.indexOf('id="mp-loading"'), app.indexOf('<!-- Plan output -->'));
    expect(mp).toContain('This can take up to 45 seconds.');
    expect(mp).not.toMatch(/10.20 seconds/);
    const wp = app.slice(app.indexOf('id="wpg-loading"'), app.indexOf('id="wpg-loading"') + 600);
    expect(wp).toContain('Usually 10 to 20 seconds.');
    expect(wp).not.toMatch(new RegExp('[' + String.fromCharCode(0x2013) + String.fromCharCode(0x2014) + ']'));
  });

  test('6: coach dashboard header stays on one line on phones', () => {
    const line = app.split('\n').find((l) => l.includes('pt-dash-grid"'));
    expect(line).toContain('grid-template-columns:2fr 1fr');
    expect(app).toMatch(/@media \(max-width: 767px\) \{[^@]*\.pt-dash-grid\{grid-template-columns:1fr!important\}/);
    expect(app).toContain('.pt-dash-head .card-title,.pt-dash-viewall{white-space:nowrap}');
    expect(app).toContain('.card-header .btn.pt-dash-viewall{flex:0 0 auto!important;flex-shrink:0}');
    expect(app).toMatch(/class="btn btn-ghost2 btn-sm pt-dash-viewall" onclick="nav\('clients'\)"/);
    const m = app.match(/\n\.btn-sm\s*\{[^}]*?font-size:\s*([\d.]+)(rem|px)/);
    expect(m).not.toBeNull();
    expect(m[2] === 'rem' ? parseFloat(m[1]) * 16 : parseFloat(m[1])).toBeGreaterThanOrEqual(14);
  });

  test('7: Client Activity rows do not overlap on phones', () => {
    expect(app).toMatch(/<div class="client-row"[\s\S]{0,400}<div class="c-main">\s*<div class="c-name">/);
    expect(app).toMatch(/\.c-main\{[^}]*flex:1[^}]*min-width:0/);
    expect(app).toMatch(/\.c-meta\{[^}]*min-width:0;[^}]*overflow-wrap:anywhere/);
    expect(app).toMatch(/\.c-name\{[^}]*min-width:0/);
    const mq = app.match(/@media \(max-width: 480px\) \{\s*\.client-row\{flex-wrap:wrap\}[^@]*?\}\n\}/);
    expect(mq).not.toBeNull();
    expect(mq[0]).toMatch(/\.client-row \.c-stats\{[^}]*flex:1 1 100%[^}]*margin-left:0/);
  });
});
