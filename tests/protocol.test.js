import { describe, it, expect, beforeEach } from 'vitest';
import { SessionMarker, buildAbnormalShutdown } from '../src/session-marker.js';
import { ErrorQueue, MAX_ERRORS } from '../src/error-queue.js';
import { KEYS, readJSON, writeJSON, remove, isAvailable } from '../src/storage.js';
import { SDK_VERSION, runtime } from '../src/version.js';

const STATIC = {
  app_version: '9.9.9', environment: 'test', platform: 'web',
  os: 'macOS', os_version: '14.0'
};

beforeEach(() => {
  localStorage.clear();
});

describe('storage', () => {
  it('reports availability in jsdom', () => {
    expect(isAvailable()).toBe(true);
  });

  it('round-trips JSON', () => {
    expect(writeJSON('fractal:probe', { a: 1 })).toBe(true);
    expect(readJSON('fractal:probe').a).toBe(1);
  });

  it('returns null for a missing key', () => {
    expect(readJSON('fractal:absent')).toBeNull();
  });

  it('discards corrupt JSON rather than throwing', () => {
    localStorage.setItem('fractal:probe', '{not json');
    expect(readJSON('fractal:probe')).toBeNull();
    // and removes it, so it cannot wedge every later load
    expect(localStorage.getItem('fractal:probe')).toBeNull();
  });

  it('uses the key names the protocol specifies', () => {
    expect(KEYS.session).toBe('fractal:session');
    expect(KEYS.errorsQueue).toBe('fractal:errors_queue');
    expect(KEYS.crashReport).toBe('fractal:crash_report');
  });
});

describe('version', () => {
  it('reports the js runtime discriminator', () => {
    expect(runtime().name).toBe('js');
    expect(typeof runtime().version).toBe('string');
  });

  it('exposes a semver SDK_VERSION', () => {
    expect(SDK_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('SessionMarker (Layer 2)', () => {
  it('writes every key the schema requires', () => {
    const m = new SessionMarker();
    m.startNew(STATIC);
    const d = readJSON(KEYS.session);
    expect(d.session_id).toMatch(/^ses_/);
    expect(d.started_at).toMatch(/Z$/);
    expect(d.last_heartbeat_at).toMatch(/Z$/);
    expect(d.runtime.name).toBe('js');
    expect(d.app_version).toBe('9.9.9');
    expect(d.clean).toBe(false);
    expect(d.sdk_version).toBe(SDK_VERSION);
    expect(Array.isArray(d.breadcrumbs)).toBe(true);
  });

  it('returns the previous marker before startNew overwrites it', () => {
    const first = new SessionMarker();
    first.startNew(STATIC);
    const firstId = first.currentSessionId();

    const second = new SessionMarker();
    expect(second.loadPrevious().session_id).toBe(firstId);
    second.startNew(STATIC);
    expect(second.currentSessionId()).not.toBe(firstId);
  });

  it('flips clean only on an explicit graceful shutdown', () => {
    const m = new SessionMarker();
    m.startNew(STATIC);
    expect(readJSON(KEYS.session).clean).toBe(false);
    m.markClean();
    expect(readJSON(KEYS.session).clean).toBe(true);
  });

  it('records how the crash was detected', () => {
    const m = new SessionMarker();
    m.startNew(STATIC);
    m.markCrashedVia('notification');
    expect(readJSON(KEYS.session).crashed_via).toBe('notification');
  });

  it('refreshes the heartbeat snapshot', () => {
    const m = new SessionMarker();
    m.startNew(STATIC);
    m.tick([{ message: 'a' }], { id: 'p1' }, { build: 'release' });
    const d = readJSON(KEYS.session);
    expect(d.breadcrumbs).toHaveLength(1);
    expect(d.user.id).toBe('p1');
    expect(d.tags.build).toBe('release');
  });
});

describe('buildAbnormalShutdown', () => {
  it('builds the event shape the protocol specifies', () => {
    const prev = {
      session_id: 'ses_prev', started_at: 't0', last_heartbeat_at: 't1',
      runtime: { name: 'js', version: 'browser' }, app_version: '1.2.3',
      environment: 'prod', platform: 'web', sdk_version: '0.9.0',
      breadcrumbs: [{ message: 'last thing' }], tags: { build: 'release' },
      user: { id: 'p9' }
    };
    const e = buildAbnormalShutdown(prev);
    expect(e.error_type).toBe('AbnormalShutdown');
    expect(e.severity).toBe('fatal');
    expect(e.handled).toBe(false);
    expect(e.tags.crash_type).toBe('abnormal_shutdown');
    expect(e.tags.build).toBe('release');
    expect(e.extra.crashed_via).toBe('heartbeat');
    expect(e.extra.previous_session_id).toBe('ses_prev');
    expect(e.extra.prev_sdk_version).toBe('0.9.0');
    expect(e.breadcrumbs).toHaveLength(1);
    expect(e.runtime.name).toBe('js');
  });

  it('reports a notification-detected crash as such', () => {
    const e = buildAbnormalShutdown({ crashed_via: 'notification', tags: {} });
    expect(e.extra.crashed_via).toBe('notification');
  });

  it('defaults prev_sdk_version to an empty string, never omitting it', () => {
    const e = buildAbnormalShutdown({ tags: {} });
    expect(e.extra.prev_sdk_version).toBe('');
  });
});

describe('ErrorQueue (Layer 3)', () => {
  it('persists before any send, so a dead tab loses nothing', () => {
    const q = new ErrorQueue();
    q.add({ error_type: 'X' });
    expect(readJSON(KEYS.errorsQueue)).toHaveLength(1);
  });

  it('restores what a previous page left behind', () => {
    writeJSON(KEYS.errorsQueue, [{ error_type: 'old' }]);
    const q = new ErrorQueue();
    expect(q.restore()).toBe(1);
    expect(q.snapshot()[0].error_type).toBe('old');
  });

  it('caps at MAX_ERRORS and drops the oldest first', () => {
    const q = new ErrorQueue();
    for (let i = 0; i < MAX_ERRORS + 5; i++) q.add({ error_type: 'E', n: i });
    expect(q.size()).toBe(MAX_ERRORS);
    expect(q.snapshot()[0].n).toBe(5);
  });

  it('clears only the sent prefix', () => {
    const q = new ErrorQueue();
    q.add({ n: 1 }); q.add({ n: 2 }); q.add({ n: 3 });
    q.clearSent(2);
    expect(q.size()).toBe(1);
    expect(q.snapshot()[0].n).toBe(3);
  });

  it('removes the stored key once fully drained', () => {
    const q = new ErrorQueue();
    q.add({ n: 1 });
    q.clearSent(1);
    expect(readJSON(KEYS.errorsQueue)).toBeNull();
  });
});
