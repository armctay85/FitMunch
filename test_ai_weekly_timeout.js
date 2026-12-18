/**
 * FM-09: the unfiltered weekly review lets xAI wait up to 55s (opt-in timeoutMs);
 * every other caller keeps the 20s default. No network: https is mocked, timers are fake.
 */
const fs = require('fs');
const path = require('path');

const net = { delayMs: 0, timeouts: [] };

jest.mock('https', () => {
  const EE = require('events');
  return {
    request(opts, cb) {
      const req = new EE();
      req.write = () => true;
      req.destroy = () => {};
      req.end = () => {
        net.timeouts.push(opts.timeout);
        setTimeout(() => {
          const res = new EE();
          res.statusCode = 200;
          if (cb) cb(res);
          res.emit('data', Buffer.from(JSON.stringify({ choices: [{ message: { content: '{"ok":1}' } }] })));
          res.emit('end');
        }, net.delayMs);
      };
      return req;
    },
  };
});

describe('FM-09 weekly review xAI timeout', () => {
  let ai;
  beforeEach(() => {
    jest.useFakeTimers();
    net.delayMs = 0; net.timeouts = [];
    process.env.XAI_API_KEY = 'test-key';
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    jest.resetModules();
    ai = require('./lib/ai-client');
  });
  afterEach(() => jest.useRealTimers());

  const base = { messages: [{ role: 'user', content: 'hi' }], route: '/test' };

  test('(a) timeoutMs 55000 + budget: xAI answering at 30s succeeds, request not cut at 20s', async () => {
    net.delayMs = 30000;
    const p = ai.chatJson({ ...base, budgetMs: 75000, timeoutMs: 55000 });
    await jest.advanceTimersByTimeAsync(30000);
    const r = await p;
    expect(r.ok).toBe(true);
    expect(r.data).toEqual({ ok: 1 });
    expect(net.timeouts).toEqual([55000]);
  });

  test('(a) a reply after 55s is still cut (no unbounded wait)', async () => {
    net.delayMs = 70000;
    const p = ai.chatJson({ ...base, budgetMs: 75000, timeoutMs: 55000 });
    await jest.advanceTimersByTimeAsync(55001);
    const r = await p;
    expect(r.ok).toBe(false);
  });

  test('(b) no option: request timeout is 20000 and a 30s reply is cut', async () => {
    net.delayMs = 30000;
    const p = ai.chatJson({ ...base });
    await jest.advanceTimersByTimeAsync(20001);
    const r = await p;
    expect(net.timeouts).toEqual([20000]);
    expect(r.ok).toBe(false);
  });

  test('(b) budgetMs alone does not lengthen the 20s request timeout', async () => {
    net.delayMs = 30000;
    const p = ai.chatJson({ ...base, budgetMs: 60000 });
    await jest.advanceTimersByTimeAsync(20001);
    const r = await p;
    expect(net.timeouts).toEqual([20000]);
    expect(r.ok).toBe(false);
  });

  test('api_server passes the 55s constant only on the unfiltered weekly-review call', () => {
    const src = fs.readFileSync(path.join(__dirname, 'api_server.js'), 'utf8');
    expect(src).toMatch(/WEEKLY_REVIEW_TIMEOUT_MS = 55000/);
    expect(src).toMatch(/callReview\(undefined, WEEKLY_REVIEW_BUDGET_MS, WEEKLY_REVIEW_TIMEOUT_MS\)/);
    expect(src.match(/WEEKLY_REVIEW_TIMEOUT_MS\)/g)).toHaveLength(1);
  });
});
