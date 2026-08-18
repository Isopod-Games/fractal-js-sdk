// The Fractal facade — the same shape as the Godot and LÖVE ports.
//
//   import Fractal from '@fractal/analytics/src/fractal.js';
//
//   Fractal.configure({ apiKey: '...', endpoint: '...' });
//   Fractal.analytics.track('level_complete', { level: 5 });
//   Fractal.errors.captureError(new Error('boom'));
//   Fractal.translations.tr('menu.play');
//
// The existing `analytics` singleton in fractal-analytics.js keeps working
// unchanged; this is an additional entry point, not a replacement. A game
// already calling analytics.init(...) needs no changes.
//
// A disabled subsystem is a table of no-ops rather than null, so call sites
// never need a guard — the same contract the other SDKs give.

import { FractalAnalytics } from './fractal-analytics.js';
import { Translations } from './translations.js';
import { SDK_VERSION, runtime } from './version.js';

const noop = () => {};

function disabledTranslations() {
  return {
    isEnabled: () => false,
    tr: (key) => key,
    sync: async () => [],
    syncLocale: async () => ({ status: 'disabled' }),
    setLocale: noop,
    getLocale: () => '',
    getCatalog: () => ({}),
    availableLocales: () => [],
    loadBundled: noop
  };
}

class Fractal {
  constructor() {
    this._configured = false;
    this._analytics = null;
    this.analytics = null;
    this.errors = null;
    this.translations = disabledTranslations();
  }

  get version() {
    return SDK_VERSION;
  }

  get runtime() {
    return runtime();
  }

  isConfigured() {
    return this._configured;
  }

  configure(options = {}) {
    if (this._configured) {
      console.warn('[Fractal] configure called twice; ignoring the second call');
      return this;
    }
    if (!options.apiKey) throw new Error('[Fractal] apiKey is required');
    if (!options.endpoint) throw new Error('[Fractal] endpoint is required');

    const instance = new FractalAnalytics();
    instance.init(options);
    this._analytics = instance;

    // Analytics and errors are two views onto the same client: they share the
    // player id and session token, so an error is attributable to the same
    // player as the surrounding events.
    this.analytics = {
      track: (type, payload) => instance.track(type, payload),
      flush: () => instance.flush(),
      shutdown: () => instance.shutdown(),
      getPlayerId: () => instance.playerId,
      getSessionToken: () => instance.sessionId,
      getPendingEventCount: () => (instance._peekAll ? instance._peekAll().length : 0),
      isEnabled: () => true
    };

    this.errors = {
      captureError: (error, opts) => instance.captureError(error, opts),
      captureMessage: (message, severity = 'info') =>
        instance.captureError(new Error(message), { severity, handled: true }),
      addBreadcrumb: (message, category = 'default', level = 'info', data) =>
        instance._addBreadcrumb({ message, category, level, data, timestamp: new Date().toISOString() }),
      setUser: (id, extra = {}) => { instance.user = { id, ...extra }; },
      setTag: (key, value) => { instance.tags = { ...(instance.tags || {}), [key]: value }; },
      isEnabled: () => instance.config.captureErrors !== false,
      pendingCount: () => instance.errorBuffer.length
    };

    this.translations = options.translations
      ? new Translations({
          apiKey: options.apiKey,
          apiUrl: options.translations.apiUrl,
          locales: options.translations.locales,
          defaultLocale: options.translations.defaultLocale,
          enabled: options.translations.enabled !== false
        })
      : disabledTranslations();

    this._configured = true;
    return this;
  }

  async shutdown() {
    if (!this._configured) return;
    if (this._analytics) await this._analytics.shutdown();
    this._configured = false;
    this.analytics = null;
    this.errors = null;
    this.translations = disabledTranslations();
  }
}

export const fractal = new Fractal();
export { Fractal };
export default fractal;
