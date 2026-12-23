/** WIL-45 follow-up: approved sender footer, signup consent label, S-R2-1 select width, FM-31 canvas bottom margin. */
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://test:test@localhost:5432/test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';

const fs = require('fs');
const path = require('path');
const sink = require('./lib/email-dry-run-sink');
const onboarding = require('./lib/onboarding-emails');
const brief = require('./lib/coach-weekly-brief');

const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const EXPECTED_SENDER = 'FitMunch, a business of DEVELOOP (ABN 30 140 738 615) · support@fitmunch.com.au';
const UNSUB = 'https://www.fitmunch.com.au/api/email/unsubscribe?token=abc';

describe('approved sender line and consent label', () => {
  it('exports the exact approved strings', () => {
    expect(sink.FITMUNCH_SENDER_LINE).toBe(EXPECTED_SENDER);
    expect(sink.FITMUNCH_SENDER_LINE.includes('·')).toBe(true);
    expect(sink.SIGNUP_CONSENT_LABEL).toBe('Email me tips and updates about getting started with FitMunch. You can unsubscribe any time.');
  });

  it('passes the sender validator and carries no banned entity wording or dashes', () => {
    expect(sink.validateSenderLine(sink.FITMUNCH_SENDER_LINE).ok).toBe(true);
    for (const s of [sink.FITMUNCH_SENDER_LINE, sink.SIGNUP_CONSENT_LABEL]) {
      expect(s).not.toMatch(/pty\.?\s*ltd|inc\.?\s*gst/i);
      expect(s).not.toMatch(new RegExp('[' + String.fromCharCode(0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d) + ']'));
    }
  });

  it('is in the onboarding Day 1 and Day 7 emails, which stay dry-run with their old footer', () => {
    expect(onboarding.DRY_RUN).toBe(true);
    for (const step of ['day1', 'day7']) {
      const mail = onboarding.buildOnboardingEmail({ step, name: 'Sam', userId: '3f1c2b9a-7d4e-4a55-9b1e-0c6f2d8a4e71' });
      expect(mail.bodyText).toContain(EXPECTED_SENDER);
      expect(mail.bodyHtml).toContain('DEVELOOP (ABN 30 140 738 615) · support@fitmunch.com.au');
      expect(mail.bodyHtml).toContain('fitmunch.com.au/support');
      expect(mail.bodyHtml).toContain('FitMunch. Made in Australia for Australian shops.');
      expect(mail.listUnsubscribe).toBeTruthy();
    }
  });

  it('is in the trial reminder footer helper output and not forced onto other notes', () => {
    const emailApi = require('./server/email');
    const base = { headline: 'h', lede: 'l', paragraphs: ['p'], buttonUrl: 'https://www.fitmunch.com.au/', buttonLabel: 'Go' };
    expect(emailApi.brandedNote({ ...base, senderLine: EXPECTED_SENDER }).bodyText).toContain(EXPECTED_SENDER);
    expect(emailApi.brandedNote(base).bodyText).not.toContain('DEVELOOP');
    expect(read('server/email.js')).toMatch(/Cancel trial',\s*senderLine: require\('\.\.\/lib\/email-dry-run-sink'\)\.FITMUNCH_SENDER_LINE/);
  });

  it('is in the coach brief with the global unsubscribe and the reason line, still dry-run', () => {
    expect(brief.DRY_RUN).toBe(true);
    const mail = brief.buildCoachBrief({ coach: { id: 'c1', name: 'Alex' }, clients: [], unsubscribeUrl: UNSUB });
    expect(mail.text).toContain(EXPECTED_SENDER);
    expect(mail.html).toContain('DEVELOOP (ABN 30 140 738 615) · support@fitmunch.com.au');
    expect(mail.text).toContain('You are getting this because you coach clients on FitMunch.');
    expect(mail.text).toContain(`Unsubscribe: ${UNSUB}`);
    expect(mail.headers['List-Unsubscribe']).toBe(`<${UNSUB}>`);
  });

  it('keeps every send hard-locked in source', () => {
    for (const f of ['lib/onboarding-emails.js', 'lib/coach-weekly-brief.js']) {
      expect(read(f)).toContain('const DRY_RUN = true;');
    }
  });
});

describe('S-R2-1 detail phase select', () => {
  const html = read('public/app.html');
  it('has no inline width override and a wrapping flex rule', () => {
    const tag = html.match(/<select[^>]*id="detail-phase"[^>]*>/)[0];
    expect(tag).not.toMatch(/width:\s*130px/);
    expect(tag).not.toMatch(/style=/);
    expect(html).toContain('#detail-phase{flex:1 1 160px;min-width:150px;width:auto;max-width:100%}');
    expect(html).not.toMatch(/#detail-phase\{[^}]*width:130px/);
  });
});

describe('FM-31 progress card bottom margin', () => {
  const html = read('public/app.html');
  it('leaves at least 36px under the last baseline on a 1080px canvas', () => {
    const ref = Number(html.match(/ctx\.fillText\(refShown, 540, (\d+)\)/)[1]);
    const coach = Number(html.match(/ctx\.fillText\(shown, 540, (\d+)\)/)[1]);
    const tag = Number(html.match(/#FitnessAustralia',540,(\d+)\)/)[1]);
    expect(1080 - ref).toBeGreaterThanOrEqual(36);
    expect(ref).toBeGreaterThan(coach);
    expect(coach).toBeGreaterThan(tag);
    expect(coach - tag).toBeGreaterThanOrEqual(40);
    expect(ref - coach).toBeGreaterThanOrEqual(30);
  });
  it('keeps the horizontal clamp', () => {
    expect(html).toContain('ctx.measureText(line).width > 920');
    expect(html).toContain('ctx.measureText(refLine).width > 960');
    expect(html).toContain('ctx.measureText(refShown).width > 960');
  });
});

describe('macro grocery list page', () => {
  it('has the sharpened head tags and the direct answer, with no store names or price marks', () => {
    const page = read('public/weekly-meal-plan-australia.html');
    expect(page).toMatch(/<title>Weekly Meal Plan Australia and Macro Grocery List \| FitMunch<\/title>/);
    expect(page).toContain('How a macro matched grocery list works in FitMunch');
    expect(page).toContain('href="/app.html#shopping"');
    expect(page).toContain('href="/app.html#upgrade"');
    expect(page).not.toMatch(/woolworths|coles|aldi/i);
    for (const f of ['public/haul-teardown.html', 'public/macro-meal-planner.html', 'public/grocery-meal-planner.html']) {
      expect(read(f)).toContain('href="/weekly-meal-plan-australia"');
    }
    for (const f of ['public/for-pts.html', 'public/privacy.html']) {
      expect(read(f)).not.toContain('href="/weekly-meal-plan-australia"');
    }
  });
});
