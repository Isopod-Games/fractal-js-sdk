// Layer 2 of CRASH_PROTOCOL.md: the heartbeat session marker.
//
// Layer 1 (window.onerror) only sees errors the page lives through. It cannot
// see a tab kill, an OOM kill, a browser crash, or a force quit — the page
// simply stops existing. Layer 2 changes the question from "did the dying page
// tell us?" to "did the next load find a marker that was never cleaned up?".
//
// Schema matches the spec exactly, including sdk_version, which is written as
// an empty string rather than omitted when unset.

import { KEYS, readJSON, writeJSON, remove } from './storage.js';
import { SDK_VERSION, runtime } from './version.js';

const DEFAULT_HEARTBEAT_MS = 10000;

export class SessionMarker {
  constructor(options = {}) {
    this.heartbeatMs = options.heartbeatMs || DEFAULT_HEARTBEAT_MS;
    this.data = null;
    this._timer = null;
  }

  // The marker left by the previous page. Read this before startNew, which
  // overwrites it.
  loadPrevious() {
    return readJSON(KEYS.session);
  }

  startNew(staticFields = {}) {
    const now = new Date().toISOString();
    this.data = {
      session_id: staticFields.session_id || `ses_${cryptoId()}`,
      started_at: now,
      last_heartbeat_at: now,
      runtime: runtime(),
      app_version: staticFields.app_version || '',
      environment: staticFields.environment || '',
      platform: staticFields.platform || '',
      os: staticFields.os || '',
      os_version: staticFields.os_version || '',
      user: staticFields.user || {},
      tags: staticFields.tags || {},
      breadcrumbs: [],
      clean: false,
      sdk_version: SDK_VERSION
    };
    this._write();
    return this.data;
  }

  tick(breadcrumbs, user, tags) {
    if (!this.data) return;
    this.data.last_heartbeat_at = new Date().toISOString();
    if (breadcrumbs) this.data.breadcrumbs = breadcrumbs;
    if (user) this.data.user = user;
    if (tags) this.data.tags = tags;
    this._write();
  }

  // Only a graceful shutdown may set this. Anything else leaves clean=false,
  // which is exactly what the next load reads as an abnormal end.
  markClean() {
    if (!this.data) return;
    this.data.clean = true;
    this._write();
  }

  markCrashedVia(reason) {
    if (!this.data) return;
    this.data.crashed_via = reason;
    this._write();
  }

  startHeartbeat(collect) {
    if (typeof setInterval !== 'function') return;
    this.stopHeartbeat();
    this._timer = setInterval(() => {
      const snapshot = (typeof collect === 'function' && collect()) || {};
      this.tick(snapshot.breadcrumbs, snapshot.user, snapshot.tags);
    }, this.heartbeatMs);
    // Never hold a Node process open on the heartbeat alone.
    if (this._timer && typeof this._timer.unref === 'function') this._timer.unref();
  }

  stopHeartbeat() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  clear() {
    this.data = null;
    remove(KEYS.session);
  }

  currentSessionId() {
    return this.data ? this.data.session_id : '';
  }

  _write() {
    writeJSON(KEYS.session, this.data);
  }
}

// Builds the AbnormalShutdown event described in CRASH_PROTOCOL.md § Layer 2.
export function buildAbnormalShutdown(previous) {
  const detected = previous.crashed_via || 'heartbeat';
  return {
    error_type: 'AbnormalShutdown',
    message:
      `Previous session ended abnormally (last heartbeat ${previous.last_heartbeat_at}, ` +
      `detected via ${detected})`,
    severity: 'fatal',
    handled: false,
    stack_trace: '',
    breadcrumbs: previous.breadcrumbs || [],
    tags: Object.assign({}, previous.tags || {}, { crash_type: 'abnormal_shutdown' }),
    user: previous.user,
    extra: {
      crashed_via: detected,
      previous_session_id: previous.session_id,
      started_at: previous.started_at,
      last_heartbeat_at: previous.last_heartbeat_at,
      runtime: previous.runtime,
      prev_app_version: previous.app_version,
      prev_environment: previous.environment,
      prev_platform: previous.platform,
      prev_sdk_version: previous.sdk_version || ''
    },
    release: previous.app_version,
    environment: previous.environment,
    runtime: runtime(),
    timestamp: new Date().toISOString()
  };
}

function cryptoId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '');
  }
  return Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2);
}
