/**
 * lib/ai-router.js and its use from lib/ai-client.js. No network: global fetch
 * and the https module are mocked.
 */
const KEY = 'or-test-KEY-0123456789abcdef-SECRET';
const DEEPSEEK = 'deepseek/deepseek-v4.1-flash';
const HAIKU = 'anthropic/claude-haiku-5.5';
const BLOCKED = ['alibaba', 'baidu', 'bytedance', 'deepseek', 'huawei', 'minimax', 'moonshotai', 'nex-agi', 'novita', 'qwen', 'siliconflow', 'stepfun', 'streamlake', 'tencent', 'volcengine', 'xiaomi', 'z-ai', 'zhipu'];

const MEAL_DAY = JSON.stringify({ planName: 'p', days: [{ day: 'Monday', meals: { breakfast: { name: 'Eggs' } } }] });
const REVIEW = JSON.stringify({ headline: 'Solid week', wins: ['Logged 5 days'], focus: ['More protein'], score: 7 });
const RECEIPT = JSON.stringify({ items: [{ name: 'Chicken breast', quantity: 1, unit: 'kg', price: 12 }] });

function orReply(content, extra = {}) {
  return { status: 200, body: { choices: [{ message: { content } }], usage: { prompt_tokens: 11, completion_tokens: 5 }, ...extra } };
}

describe('AI router', () => {
  const ORIG = { ...process.env };
  let fetchMock;
  let httpsHosts;
  let logs;

  function installHttps() {
    const https = require('https');
    httpsHosts = [];
    jest.spyOn(https, 'request').mockImplementation((opts, cb) => {
      httpsHosts.push(opts.hostname);
      const h = {};
      const req = {
        on(e, fn) { h[e] = fn; return req; },
        write() {},
        destroy() {},
        setTimeout() {},
        end() {
          const res = {
            statusCode: 200,
            on(e, fn) {
              if (e === 'data') fn(Buffer.from(JSON.stringify({ choices: [{ message: { content: 'legacy answer' } }], usage: { prompt_tokens: 1, completion_tokens: 2 } })));
              if (e === 'end') fn();
            },
          };
          cb(res);
        },
      };
      return req;
    });
  }

  // handler(body, call) returns { status, body } or { hang: true } or { throw: true }.
  function installFetch(handler) {
    fetchMock = jest.fn((url, init) => {
      const out = handler(JSON.parse(init.body), fetchMock.mock.calls.length, init);
      if (out.throw) return Promise.reject(new TypeError('fetch failed'));
      if (out.hang) {
        return new Promise((_, reject) => {
          init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      }
      return Promise.resolve({
        ok: out.status >= 200 && out.status < 300,
        status: out.status,
        text: async () => (typeof out.body === 'string' ? out.body : JSON.stringify(out.body)),
      });
    });
    global.fetch = fetchMock;
  }

  function loadClient() {
    jest.resetModules();
    return require('./lib/ai-client');
  }

  function on() {
    process.env.AI_OPENROUTER_ENABLED = 'true';
    process.env.OPENROUTER_API_KEY = KEY;
  }

  beforeEach(() => {
    process.env = { ...ORIG };
    delete process.env.DATABASE_URL;
    for (const k of Object.keys(process.env)) if (/^AI_(MODEL|OPENROUTER)/.test(k) || k === 'OPENROUTER_API_KEY') delete process.env[k];
    process.env.XAI_API_KEY = 'xai-test-key';
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    logs = [];
    for (const m of ['info', 'log', 'warn', 'error']) {
      jest.spyOn(console, m).mockImplementation((...a) => { logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); });
    }
    installHttps();
  });

  afterEach(() => {
    process.env = { ...ORIG };
    delete global.fetch;
    jest.restoreAllMocks();
    jest.resetModules();
  });

  const chatOpts = (route, extra = {}) => ({ system: 'SYSTEM-PROMPT-TEXT', messages: [{ role: 'user', content: 'USER-PROMPT-TEXT' }], maxTokens: 200, temperature: 0.6, route, ...extra });

  describe('off by default', () => {
    test.each([
      ['flag unset', () => { process.env.OPENROUTER_API_KEY = KEY; }],
      ['flag false', () => { process.env.AI_OPENROUTER_ENABLED = 'false'; process.env.OPENROUTER_API_KEY = KEY; }],
      ['flag yes', () => { process.env.AI_OPENROUTER_ENABLED = 'yes'; process.env.OPENROUTER_API_KEY = KEY; }],
      ['flag on, key missing', () => { process.env.AI_OPENROUTER_ENABLED = 'true'; }],
      ['flag on, key blank', () => { process.env.AI_OPENROUTER_ENABLED = '1'; process.env.OPENROUTER_API_KEY = '   '; }],
    ])('%s: no OpenRouter call, today chain answers', async (_n, setup) => {
      setup();
      installFetch(() => orReply('should not be called'));
      const ai = loadClient();
      const r = await ai.chat(chatOpts('/ai/chat'));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(httpsHosts).toEqual(['api.x.ai']);
      expect(r).toMatchObject({ ok: true, provider: 'xai', text: 'legacy answer' });
      expect(logs.some((l) => l.includes('[ai-router]'))).toBe(false);
    });

    test('hasProvider: unchanged when off, true with only the OpenRouter key when on', () => {
      delete process.env.XAI_API_KEY;
      process.env.OPENROUTER_API_KEY = KEY;
      expect(loadClient().hasProvider()).toBe(false);
      process.env.AI_OPENROUTER_ENABLED = ' TRUE ';
      expect(loadClient().hasProvider()).toBe(true);
      delete process.env.OPENROUTER_API_KEY;
      expect(loadClient().hasProvider()).toBe(false);
    });
  });

  test('routedVisionAvailable follows the flag and key', () => {
    delete process.env.XAI_API_KEY;
    process.env.OPENROUTER_API_KEY = KEY;
    expect(loadClient().routedVisionAvailable()).toBe(false);
    on();
    expect(loadClient().routedVisionAvailable()).toBe(true);
    process.env.AI_MODEL_RECEIPT_SCAN = 'off';
    expect(loadClient().routedVisionAvailable()).toBe(false);
  });

  describe('task to model', () => {
    test.each([
      ['/ai/insight', DEEPSEEK],
      ['/ai/chat', DEEPSEEK],
    ])('%s text goes to %s', async (route, model) => {
      on();
      installFetch(() => orReply('Eat more protein.'));
      const ai = loadClient();
      const r = await ai.chat(chatOpts(route));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/chat/completions');
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body.model).toBe(model);
      expect(body.reasoning).toEqual({ effort: 'none' });
      expect(body.response_format).toBeUndefined();
      expect(httpsHosts).toEqual([]);
      expect(r).toMatchObject({ ok: true, provider: 'openrouter', model, text: 'Eat more protein.', usage: { promptTokens: 11, completionTokens: 5 } });
      expect(logs.some((l) => /^\[ai-router\] task=\w+ model=deepseek\/deepseek-v4\.1-flash latency_ms=\d+ fallback=false$/.test(l))).toBe(true);
    });

    test('meal plan goes to DeepSeek as JSON and chatJson parses it', async () => {
      on();
      installFetch(() => orReply(MEAL_DAY));
      const ai = loadClient();
      const r = await ai.chatJson(chatOpts('/meal-plan/generate'));
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body.model).toBe(DEEPSEEK);
      expect(body.response_format).toEqual({ type: 'json_object' });
      expect(r.ok).toBe(true);
      expect(r.data.days).toHaveLength(1);
    });

    test('meal plan accepts the single-day shape the planner accepts', async () => {
      on();
      installFetch(() => orReply(JSON.stringify({ day: 'Monday', meals: { lunch: { name: 'x' } } })));
      const r = await loadClient().chatJson(chatOpts('/meal-plan/generate'));
      expect(r.provider).toBe('openrouter');
    });

    test('weekly review goes to Haiku 5.5 without temperature', async () => {
      on();
      installFetch(() => orReply(REVIEW));
      const r = await loadClient().chatJson(chatOpts('/ai/weekly-review'));
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body.model).toBe(HAIKU);
      expect(body.temperature).toBeUndefined();
      expect(r.data.headline).toBe('Solid week');
    });

    test.each(['/receipt/scan', '/receipt/first-scan', undefined])('receipt vision (%s) goes to DeepSeek with the image', async (route) => {
      on();
      installFetch(() => orReply(RECEIPT));
      const r = await loadClient().vision({ imageBase64: 'QUJD', mimeType: 'image/png', prompt: 'read', route, jsonMode: true, maxTokens: 1200, temperature: 0 });
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body.model).toBe(DEEPSEEK);
      expect(body.temperature).toBe(0);
      expect(body.messages[0].content[1].image_url.url).toBe('data:image/png;base64,QUJD');
      expect(httpsHosts).toEqual([]);
      expect(r).toMatchObject({ ok: true, provider: 'openrouter', model: DEEPSEEK });
    });

    test('a caller temperature of 0 is sent as 0, undefined as 0.7, like the legacy chat', async () => {
      on();
      const bodies = [];
      installFetch((b) => { bodies.push(b); return orReply('hello'); });
      const ai = loadClient();
      await ai.chat(chatOpts('/ai/chat', { temperature: 0 }));
      await ai.chat(chatOpts('/ai/chat', { temperature: undefined }));
      expect(bodies[0].temperature).toBe(0);
      expect(bodies[1].temperature).toBe(0.7);
    });

    test('fallback log names the model that answered, never none', () => {
      const f = loadClient()._servedModelForTests;
      expect(f({ ok: true, model: 'grok-4.3', provider: 'xai' })).toBe('grok-4.3');
      expect(f({ ok: true, provider: 'xai' })).toBe('grok-4.3');
      expect(f({ ok: true, provider: 'openai' })).toBe('gpt-4o-mini');
      expect(f({ ok: true, provider: 'anthropic' })).toBe('claude-haiku-4-5');
      expect(f({ ok: true, provider: 'other' })).toBe('other-fallback');
      expect(f({ ok: true })).toBe('legacy-fallback');
      expect(f({ ok: false })).toBe('none');
    });

    test('flag on with no key: vision makes no fetch and logs nothing new', async () => {
      process.env.AI_OPENROUTER_ENABLED = 'true';
      installFetch(() => orReply('x'));
      await loadClient().vision({ imageBase64: 'QUJD', prompt: 'p', route: '/receipt/scan', jsonMode: true });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(logs.some((l) => l.includes('[ai-router]') || /openrouter/i.test(l))).toBe(false);
    });

    test('workout plan stays on today chain', async () => {
      on();
      installFetch(() => orReply('{}'));
      const r = await loadClient().chatJson(chatOpts('/ai/workout-plan'));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(httpsHosts).toEqual(['api.x.ai']);
      expect(r.provider).toBe('xai');
    });

    test.each([undefined, '/something/else', '/receipt/scan', 'constructor'])('unknown chat route %s stays on today chain', async (route) => {
      on();
      installFetch(() => orReply('x'));
      await loadClient().chat(chatOpts(route));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(httpsHosts).toEqual(['api.x.ai']);
    });

    test('vision with an unrelated route stays on today chain', async () => {
      on();
      installFetch(() => orReply('x'));
      await loadClient().vision({ imageBase64: 'QUJD', prompt: 'p', route: '/other' });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(httpsHosts).toEqual(['api.x.ai']);
    });

    test('forceProvider keeps today behaviour', async () => {
      on();
      installFetch(() => orReply('x'));
      const r = await loadClient().chat(chatOpts('/ai/chat', { forceProvider: 'xai' }));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(r.provider).toBe('xai');
    });
  });

  describe('privacy routing on every request', () => {
    test.each([
      ['/ai/insight', 'chat'], ['/ai/chat', 'chat'], ['/meal-plan/generate', 'chat'], ['/ai/weekly-review', 'chat'], ['/receipt/scan', 'vision'],
    ])('%s', async (route, kind) => {
      on();
      installFetch(() => orReply(route === '/receipt/scan' ? RECEIPT : route === '/meal-plan/generate' ? MEAL_DAY : route === '/ai/weekly-review' ? REVIEW : 'ok'));
      const ai = loadClient();
      if (kind === 'vision') await ai.vision({ imageBase64: 'QUJD', prompt: 'p', route, jsonMode: true });
      else await ai.chat(chatOpts(route));
      const { provider } = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(provider.ignore).toEqual(BLOCKED);
      expect(provider.data_collection).toBe('deny');
      expect(provider.zdr).toBe(true);
      expect(provider.require_parameters).toBe(true);
    });

    test('the key is only in the Authorization header and never in a log or body', async () => {
      on();
      installFetch(() => ({ status: 500, body: { error: { message: `bad ${KEY}` } } }));
      const ai = loadClient();
      await ai.chat(chatOpts('/ai/chat'));
      await ai.chat(chatOpts('/ai/chat'));
      for (const [url, init] of fetchMock.mock.calls) {
        expect(init.headers.Authorization).toBe(`Bearer ${KEY}`);
        expect(url).not.toContain(KEY);
        expect(init.body).not.toContain(KEY);
      }
      const all = logs.join('\n');
      expect(all).not.toContain(KEY);
      expect(all).not.toContain('USER-PROMPT-TEXT');
      expect(all).not.toContain('SYSTEM-PROMPT-TEXT');
      expect(all).not.toContain('legacy answer');
    });
  });

  describe('env overrides', () => {
    test('model override per task', async () => {
      on();
      process.env.AI_MODEL_COACH_CHAT = 'google/gemini-custom';
      installFetch(() => orReply('ok'));
      await loadClient().chat(chatOpts('/ai/chat'));
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe('google/gemini-custom');
    });

    test.each(['off', 'current', ' OFF '])('override %j keeps today chain for that task only', async (v) => {
      on();
      process.env.AI_MODEL_COACH_CHAT = v;
      installFetch(() => orReply('{"headline":"h","wins":["w"],"focus":["f"],"score":5}'));
      const ai = loadClient();
      const r = await ai.chat(chatOpts('/ai/chat'));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(r.provider).toBe('xai');
      await ai.chatJson(chatOpts('/ai/weekly-review'));
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    test('a malformed override does not reach OpenRouter', async () => {
      on();
      process.env.AI_MODEL_DAILY_INSIGHT = 'not a model; drop';
      installFetch(() => orReply('x'));
      await loadClient().chat(chatOpts('/ai/insight'));
      expect(fetchMock).not.toHaveBeenCalled();
    });

    test('receipts never go to an Anthropic model, even by override', async () => {
      on();
      process.env.AI_MODEL_RECEIPT_SCAN = HAIKU;
      installFetch(() => orReply(RECEIPT));
      await loadClient().vision({ imageBase64: 'QUJD', prompt: 'p', route: '/receipt/scan', jsonMode: true });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    test('per-task timeout env aborts the request', async () => {
      on();
      process.env.AI_OPENROUTER_TIMEOUT_MS_COACH_CHAT = '1000';
      installFetch(() => ({ hang: true }));
      const t = Date.now();
      const r = await loadClient().chat(chatOpts('/ai/chat'));
      expect(Date.now() - t).toBeLessThan(4000);
      expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
      expect(r.provider).toBe('xai');
    });
  });

  describe('fallback to today chain', () => {
    const cases = [
      ['HTTP 400', () => ({ status: 400, body: { error: { message: 'bad' } } })],
      ['HTTP 401 with a valid looking body', () => ({ status: 401, body: { choices: [{ message: { content: 'looks fine' } }] } })],
      ['HTTP 402', () => ({ status: 402, body: { error: { message: 'credits' } } })],
      ['HTTP 429', () => ({ status: 429, body: {} })],
      ['HTTP 503', () => ({ status: 503, body: 'down' })],
      ['error object in a 200 body', () => ({ status: 200, body: { error: { code: 502, message: 'upstream' } } })],
      ['error inside choices', () => ({ status: 200, body: { choices: [{ error: { message: 'x' } }] } })],
      ['finish_reason error', () => ({ status: 200, body: { choices: [{ finish_reason: 'error', message: { content: 'partial' } }] } })],
      ['network error', () => ({ throw: true })],
      ['unreadable body', () => ({ status: 200, body: 'not json' })],
      ['empty output', () => orReply('   ')],
      ['no choices', () => ({ status: 200, body: { choices: [] } })],
    ];
    test.each(cases)('chat: %s', async (_n, handler) => {
      on();
      installFetch(handler);
      const r = await loadClient().chat(chatOpts('/ai/chat'));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(httpsHosts).toEqual(['api.x.ai']);
      expect(r).toMatchObject({ ok: true, provider: 'xai', text: 'legacy answer' });
      expect(logs.some((l) => /^\[ai-router\] task=coach_chat model=grok-4\.3 latency_ms=\d+ fallback=true$/.test(l))).toBe(true);
    });

    test('timeout with a hung request', async () => {
      on();
      process.env.AI_OPENROUTER_TIMEOUT_MS_DAILY_INSIGHT = '1000';
      installFetch(() => ({ hang: true }));
      const r = await loadClient().chat(chatOpts('/ai/insight'));
      expect(r.provider).toBe('xai');
    });

    test.each([
      ['no JSON in text', 'sorry, cannot do that'],
      ['invalid JSON', '{"planName": '],
      ['schema: no days or meals', '{"planName":"x"}'],
      ['schema: days without meals', '{"days":[{"day":"Monday"}]}'],
    ])('meal plan %s', async (_n, content) => {
      on();
      installFetch(() => orReply(content));
      const r = await loadClient().chatJson(chatOpts('/meal-plan/generate'));
      expect(httpsHosts).toEqual(['api.x.ai']);
      expect(r.provider).toBe('xai');
    });

    test.each([
      ['no fields', '{"note":"hi"}'],
      ['empty fields', '{"headline":"","wins":[],"focus":[]}'],
      ['not an object', '[1,2]'],
    ])('weekly review schema failure: %s', async (_n, content) => {
      on();
      installFetch(() => orReply(content));
      const r = await loadClient().chatJson(chatOpts('/ai/weekly-review'));
      expect(r.provider).toBe('xai');
    });

    test.each([
      ['prose', 'I cannot read this'],
      ['empty items', '{"items":[]}'],
      ['items not an array', '{"items":"x"}'],
    ])('receipt %s falls back to xAI vision', async (_n, content) => {
      on();
      installFetch(() => orReply(content));
      const r = await loadClient().vision({ imageBase64: 'QUJD', prompt: 'p', route: '/receipt/scan', jsonMode: true });
      expect(httpsHosts).toEqual(['api.x.ai']);
      expect(r.provider).toBe('xai');
    });

    test('receipt: a bare array, a fenced object and plain smoke text are accepted', async () => {
      on();
      const ai = loadClient();
      for (const [content, jsonMode] of [['[{"name":"Milk"}]', true], ['```json\n' + RECEIPT + '\n```', true], ['OK', false]]) {
        installFetch(() => orReply(content));
        const r = await ai.vision({ imageBase64: 'QUJD', prompt: 'p', route: jsonMode ? '/receipt/scan' : undefined, jsonMode });
        expect(r.provider).toBe('openrouter');
      }
      expect(httpsHosts).toEqual([]);
    });

    test('vision: OpenRouter time comes out of the first provider share (65s worst case holds)', async () => {
      on();
      process.env.OPENAI_API_KEY = 'sk-test';
      process.env.AI_OPENROUTER_TIMEOUT_MS_RECEIPT_SCAN = '1000';
      installFetch(() => ({ hang: true }));
      const seen = [];
      const https = require('https');
      const base = https.request.getMockImplementation();
      https.request.mockImplementation((opts, cb) => { seen.push(opts.timeout); return base(opts, cb); });
      const r = await loadClient().vision({ imageBase64: 'QUJD', prompt: 'p', route: '/receipt/scan', jsonMode: true });
      expect(r.provider).toBe('xai');
      expect(seen[0]).toBeLessThanOrEqual(29500);
      expect(seen[0]).toBeGreaterThanOrEqual(28000);
    });

    test('with no legacy key the failure is reported as today (no provider)', async () => {
      on();
      delete process.env.XAI_API_KEY;
      installFetch(() => ({ status: 500, body: {} }));
      const ai = loadClient();
      expect(await ai.chat(chatOpts('/ai/chat'))).toEqual({ ok: false, error: 'no_provider' });
      const v = await ai.vision({ imageBase64: 'QUJD', prompt: 'p', route: '/receipt/scan' });
      expect(v).toMatchObject({ ok: false, code: 'unavailable', error: 'no_vision_provider' });
    });

    test('caller abort does not fall back', async () => {
      on();
      installFetch(() => ({ hang: true }));
      const ctrl = new AbortController();
      const p = loadClient().chat(chatOpts('/ai/chat', { signal: ctrl.signal }));
      setTimeout(() => ctrl.abort(), 50);
      const r = await p;
      expect(r).toEqual({ ok: false, error: 'aborted' });
      expect(httpsHosts).toEqual([]);
    });

    test('an already aborted signal makes no call', async () => {
      on();
      installFetch(() => orReply('x'));
      const ctrl = new AbortController();
      ctrl.abort();
      const r = await loadClient().chat(chatOpts('/ai/chat', { signal: ctrl.signal }));
      expect(r).toEqual({ ok: false, error: 'aborted' });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    test('the fallback still fits the caller budget', async () => {
      on();
      installFetch(() => ({ hang: true }));
      const t = Date.now();
      const r = await loadClient().chat(chatOpts('/ai/chat', { budgetMs: 5000 }));
      // Budget 5000: OpenRouter is capped at half (2500ms), the rest goes to the chain.
      expect(Date.now() - t).toBeLessThan(5500);
      expect(r.provider).toBe('xai');
    });

    test('a budget too small for two tries skips OpenRouter', async () => {
      on();
      installFetch(() => orReply('x'));
      const r = await loadClient().chat(chatOpts('/ai/chat', { budgetMs: 3000 }));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(r.provider).toBe('xai');
    });
  });
});
