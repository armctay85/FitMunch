'use strict';
// Prints rendered rects for /pricing at 390x844 and 1440x900. Usage: node scripts/measure_pricing_hero.js
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright-core');
const root = path.join(__dirname, '..', 'public');
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png' };
const srv = http.createServer((q, r) => {
  let p = decodeURIComponent(q.url.split('?')[0]); if (p === '/pricing') p = '/pricing.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.statusCode = 404; return r.end('{}'); }
  r.setHeader('content-type', types[path.extname(f)] || 'application/octet-stream'); r.end(fs.readFileSync(f));
});
(async () => {
  await new Promise((ok) => srv.listen(0, ok));
  const b = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const out = [];
  for (const [w, h] of [[390, 844], [1440, 900]]) {
    const pg = await b.newPage({ viewport: { width: w, height: h } });
    await pg.goto('http://127.0.0.1:' + srv.address().port + '/pricing', { waitUntil: 'load' });
    await pg.evaluate(() => { const t = document.getElementById('billing-toggle'); if (t) t.hidden = false; });
    const m = await pg.evaluate(() => {
      const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { top: Math.round(b.top + scrollY), bottom: Math.round(b.bottom + scrollY), h: Math.round(b.height) }; };
      return { hero: r('.pr-hero'), toggle: r('#billing-toggle'), plans: r('.plans'), firstCard: r('.plan'), padTop: getComputedStyle(document.querySelector('.pr-hero')).paddingTop, scrollW: document.documentElement.scrollWidth };
    });
    out.push({ vp: w + 'x' + h, ...m, visiblePlanPx: m.plans ? Math.max(0, h - m.plans.top) : 0 });
    await pg.close();
  }
  console.log('viewport | hero top-bottom | padTop | toggle.top | plans.top | plan visible px | scrollW');
  for (const o of out) console.log([o.vp, o.hero.top + '-' + o.hero.bottom, o.padTop, o.toggle && o.toggle.top, o.plans.top, o.visiblePlanPx, o.scrollW].join(' | '));
  await b.close(); srv.close();
})();
