// Integration tests: the SDK and the sample game driven against a real HTTP
// server, asserting the actual bytes on the wire.
//
// The unit tests stub fetch. These do not — they start a node server, let the
// SDK POST to it, and check the payloads against CRASH_PROTOCOL.md and the
// collector's Batch/Context/Event structs. That is the difference between
// "the code runs" and "the code speaks the protocol".

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { FractalAnalytics } from '../src/fractal-analytics.js';
import { Translations } from '../src/translations.js';
import { SDK_VERSION } from '../src/version.js';
import { KEYS, writeJSON, readJSON } from '../src/storage.js';
import { GameState, attachAnalytics, SHOP_ITEMS } from '../example-game/game.js';

// A real server that records what it receives.
function startCollector(responder) {
  return new Promise((resolve) => {
    const received = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(body); } catch { /* recorded raw below */ }
        received.push({ path: req.url, headers: req.headers, body: parsed, raw: body });
        const reply = responder ? responder(req, received.length) : { status: 202, json: {} };
        res.writeHead(reply.status, Object.assign({ 'Content-Type': 'application/json' }, reply.headers || {}));
        res.end(JSON.stringify(reply.json ?? {}));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        received,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

const waitFor = async (predicate, ms = 3000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
};

let collector;
let sdk;

beforeEach(() => { localStorage.clear(); });

afterEach(async () => {
  if (sdk && sdk.initialized) await sdk.shutdown();
  sdk = null;
  if (collector) await collector.close();
  collector = null;
});

describe('analytics over a real server', () => {
  it('POSTs a batch matching the collector Batch/Context/Event structs', async () => {
    collector = await startCollector();
    sdk = new FractalAnalytics();
    sdk.init({ apiKey: 'test-key', endpoint: `${collector.url}/v1/batch`, batchSize: 2, appVersion: '9.9.9', environment: 'test' });

    sdk.track('level_complete', { level: 5 });
    sdk.track('item_purchased', { item: 'potion' });

    expect(await waitFor(() => collector.received.length > 0)).toBe(true);

    const req = collector.received[0];
    expect(req.path).toBe('/v1/batch');
    expect(req.body.sent_at).toMatch(/Z$/);
    expect(req.body.context.player_id).toBeTruthy();
    expect(req.body.context.session_token).toBeTruthy();
    expect(req.body.context.app_version).toBe('9.9.9');
    expect(req.body.context.environment).toBe('test');
    // The protocol requires this on every payload and says never omit it.
    expect(req.body.context.sdk_version).toBe(SDK_VERSION);
    expect(req.body.events[0].event_type).toBe('level_complete');
    expect(req.body.events[0].payload.level).toBe(5);
  });

  it('sends the API key as a header, not in the body', async () => {
    collector = await startCollector();
    sdk = new FractalAnalytics();
    sdk.init({ apiKey: 'secret-key', endpoint: `${collector.url}/v1/batch`, batchSize: 1 });
    sdk.track('a');

    expect(await waitFor(() => collector.received.length > 0)).toBe(true);
    expect(collector.received[0].headers['x-api-key']).toBe('secret-key');
    expect(collector.received[0].raw).not.toContain('secret-key');
  });
});

describe('errors over a real server', () => {
  it('POSTs the /v1/errors envelope with sdk_version and the js runtime', async () => {
    collector = await startCollector();
    sdk = new FractalAnalytics();
    sdk.init({ apiKey: 'k', endpoint: `${collector.url}/v1/batch`, captureErrors: true });

    // captureError flushes on its own, so wait for the request rather than
    // forcing a second flush that would find an already-drained buffer.
    sdk.captureError(new Error('shop item missing'), { severity: 'error', handled: true });
    expect(await waitFor(() => collector.received.some((r) => r.path === '/v1/errors'))).toBe(true);

    const errReq = collector.received.find((r) => r.path === '/v1/errors');
    expect(errReq.body.context.sdk_version).toBe(SDK_VERSION);
    const ev = errReq.body.errors[0];
    expect(ev.message).toBe('shop item missing');
    expect(ev.severity).toBe('error');
    expect(ev.runtime.name).toBe('js');
    expect(ev.stack_trace).toContain('Error');
  });

  it('persists errors before the POST, so a dead tab loses nothing', async () => {
    collector = await startCollector(() => ({ status: 500, json: {} }));
    sdk = new FractalAnalytics();
    sdk.init({ apiKey: 'k', endpoint: `${collector.url}/v1/batch`, captureErrors: true });

    sdk.captureError(new Error('will not be accepted'));
    // Written to storage at capture time, before any network call succeeds.
    expect(readJSON(KEYS.errorsQueue)).toHaveLength(1);
  });

  it('replays a previous session as AbnormalShutdown on the next load', async () => {
    // What a tab kill leaves behind: a marker that was never marked clean.
    writeJSON(KEYS.session, {
      session_id: 'ses_previous', started_at: '2026-08-18T00:00:00Z',
      last_heartbeat_at: '2026-08-18T00:05:00Z',
      runtime: { name: 'js', version: 'browser' },
      app_version: '1.2.3', environment: 'prod', platform: 'web',
      breadcrumbs: [{ message: 'last thing' }], tags: { build: 'release' },
      clean: false, sdk_version: '0.9.0'
    });

    collector = await startCollector();
    sdk = new FractalAnalytics();
    sdk.init({ apiKey: 'k', endpoint: `${collector.url}/v1/batch`, captureErrors: true });

    expect(await waitFor(() => collector.received.some((r) => r.path === '/v1/errors'))).toBe(true);
    const ev = collector.received.find((r) => r.path === '/v1/errors').body.errors[0];
    expect(ev.error_type).toBe('AbnormalShutdown');
    expect(ev.severity).toBe('fatal');
    expect(ev.handled).toBe(false);
    expect(ev.tags.crash_type).toBe('abnormal_shutdown');
    expect(ev.extra.previous_session_id).toBe('ses_previous');
    expect(ev.extra.prev_sdk_version).toBe('0.9.0');
    expect(ev.breadcrumbs[0].message).toBe('last thing');
  });

  it('does not report a cleanly closed previous session', async () => {
    writeJSON(KEYS.session, {
      session_id: 'ses_clean', started_at: 't', last_heartbeat_at: 't',
      runtime: { name: 'js', version: 'browser' }, clean: true
    });

    collector = await startCollector();
    sdk = new FractalAnalytics();
    sdk.init({ apiKey: 'k', endpoint: `${collector.url}/v1/batch`, captureErrors: true });

    await new Promise((r) => setTimeout(r, 150));
    expect(collector.received.some((r) => r.path === '/v1/errors')).toBe(false);
  });

  it('treats 402 as terminal and stops sending for the session', async () => {
    collector = await startCollector((req) =>
      req.url === '/v1/errors'
        ? { status: 402, json: { code: 'feature_not_available', dropped: true } }
        : { status: 202, json: {} });

    sdk = new FractalAnalytics();
    sdk.init({ apiKey: 'k', endpoint: `${collector.url}/v1/batch`, captureErrors: true });

    sdk.captureError(new Error('gated'));
    expect(await waitFor(() => collector.received.some((r) => r.path === '/v1/errors'))).toBe(true);
    expect(await waitFor(() => sdk._errorTrackingGated === true)).toBe(true);

    const before = collector.received.filter((r) => r.path === '/v1/errors').length;
    expect(before).toBe(1);

    // The gate is permanent for the session: nothing more may go out.
    sdk.captureError(new Error('should never be sent'));
    await new Promise((r) => setTimeout(r, 150));
    expect(collector.received.filter((r) => r.path === '/v1/errors')).toHaveLength(before);
  });
});

describe('translations over a real server', () => {
  it('syncs a locale and caches the catalog with its ETag', async () => {
    collector = await startCollector(() => ({
      status: 200,
      headers: { ETag: 'W/"abc123"' },
      json: { translations: { 'menu.play': 'Jugar' } }
    }));

    const t = new Translations({ apiKey: 'k', apiUrl: collector.url, locales: ['es'], defaultLocale: 'es' });
    const result = await t.syncLocale('es');

    expect(result.status).toBe('synced');
    expect(collector.received[0].path).toBe('/api/v1/translations/sync?locale=es');
    expect(collector.received[0].headers['x-api-key']).toBe('k');
    expect(t.tr('menu.play')).toBe('Jugar');
    expect(readJSON(KEYS.translationEtags).es).toBe('W/"abc123"');
  });

  it('sends If-None-Match once an ETag is known and honours a 304', async () => {
    let calls = 0;
    collector = await startCollector(() => {
      calls += 1;
      return calls === 1
        ? { status: 200, headers: { ETag: 'W/"v1"' }, json: { translations: { greet: 'Hola' } } }
        : { status: 304, json: {} };
    });

    const t = new Translations({ apiKey: 'k', apiUrl: collector.url, locales: ['es'], defaultLocale: 'es' });
    await t.syncLocale('es');
    const second = await t.syncLocale('es');

    expect(collector.received[1].headers['if-none-match']).toBe('W/"v1"');
    expect(second.status).toBe('unchanged');
    expect(t.tr('greet')).toBe('Hola');
  });

  it('keeps serving the cache when the network fails', async () => {
    collector = await startCollector(() => ({ status: 200, json: { translations: { greet: 'Hola' } } }));
    const opts = { apiKey: 'k', apiUrl: collector.url, locales: ['es'], defaultLocale: 'es' };
    await new Translations(opts).syncLocale('es');
    await collector.close();

    // A fresh instance loads the cache in its constructor, before any network.
    const offline = new Translations(opts);
    expect(offline.tr('greet')).toBe('Hola');
    const result = await offline.syncLocale('es');
    expect(result.status).toBe('failed');
    expect(offline.tr('greet')).toBe('Hola');

    collector = null;
  });

  it('returns the key itself when a string is missing', async () => {
    const t = new Translations({ apiKey: 'k', apiUrl: 'http://unused', locales: ['en'] });
    expect(t.tr('nothing.here')).toBe('nothing.here');
  });

  it('interpolates and selects plurals', async () => {
    const t = new Translations({ apiKey: 'k', apiUrl: 'http://unused', locales: ['en'], defaultLocale: 'en' });
    t.loadBundled('en', {
      welcome: 'Hi %{name}',
      'apples.one': '%{count} apple',
      'apples.other': '%{count} apples'
    });
    expect(t.tr('welcome', { name: 'Ada' })).toBe('Hi Ada');
    expect(t.tr('apples', { count: 1 })).toBe('1 apple');
    expect(t.tr('apples', { count: 3 })).toBe('3 apples');
    expect(t.tr('welcome', {})).toBe('Hi %{name}');
  });
});

describe('the sample game end to end', () => {
  it('emits the same event vocabulary as the LÖVE sample', async () => {
    collector = await startCollector();
    sdk = new FractalAnalytics();
    sdk.init({ apiKey: 'k', endpoint: `${collector.url}/v1/batch`, batchSize: 100, captureErrors: true });

    const facade = {
      analytics: { track: (t, p) => sdk.track(t, p) },
      errors: { captureError: (e, o) => sdk.captureError(e, o) }
    };
    const state = new GameState();
    const game = attachAnalytics(facade, state);

    game.viewScreen('clicker');
    for (let i = 0; i < 10; i++) game.click();
    const denied = game.buy('auto_clicker');
    state.score = 1000;
    const bought = game.buy('auto_clicker');

    sdk.flush();
    expect(await waitFor(() => collector.received.length > 0)).toBe(true);

    const types = collector.received.flatMap((r) => (r.body.events || []).map((e) => e.event_type));
    expect(types).toContain('screen_view');
    expect(types).toContain('click');
    expect(types).toContain('achievement_unlocked');
    expect(types).toContain('purchase_failed');
    expect(types).toContain('item_purchased');

    expect(denied.ok).toBe(false);
    expect(bought.ok).toBe(true);
    expect(state.autoClickers).toBe(1);
    expect(state.score).toBe(1000 - SHOP_ITEMS.auto_clicker.cost);
  });

  it('throttles click events to one per ten clicks', async () => {
    collector = await startCollector();
    sdk = new FractalAnalytics();
    sdk.init({ apiKey: 'k', endpoint: `${collector.url}/v1/batch`, batchSize: 100 });

    const facade = { analytics: { track: (t, p) => sdk.track(t, p) }, errors: { captureError: () => {} } };
    const game = attachAnalytics(facade, new GameState());
    for (let i = 0; i < 25; i++) game.click();
    sdk.flush();

    expect(await waitFor(() => collector.received.length > 0)).toBe(true);
    const clicks = collector.received.flatMap((r) => (r.body.events || []))
      .filter((e) => e.event_type === 'click');
    expect(clicks).toHaveLength(2);
  });
});
