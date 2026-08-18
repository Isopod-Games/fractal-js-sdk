// Live translations sync — the customer-facing localization product, pulling
// approved strings for their game at runtime.
//
// Mirrors the Godot and LÖVE ports: fetch per locale with an ETag, cache the
// catalog, and fall back to the cache (then to bundled strings) whenever the
// network is unavailable. A player offline still sees translated text.

import { KEYS, readJSON, writeJSON } from './storage.js';

export class Translations {
  constructor(options = {}) {
    this.enabled = options.enabled !== false;
    this.apiUrl = (options.apiUrl || '').replace(/\/$/, '');
    this.apiKey = options.apiKey || '';
    this.locales = options.locales || [];
    this.locale = options.defaultLocale || this.locales[0] || 'en';

    this.catalogs = readJSON(KEYS.translations) || {};
    this.etags = readJSON(KEYS.translationEtags) || {};
    this.bundled = {};
    this.fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  }

  isEnabled() {
    return this.enabled;
  }

  // Strings shipped inside the game, used before any sync has succeeded.
  loadBundled(locale, catalog) {
    this.bundled[locale] = catalog || {};
  }

  setLocale(locale) {
    this.locale = locale;
  }

  getLocale() {
    return this.locale;
  }

  getCatalog(locale) {
    return this.catalogs[locale || this.locale] || {};
  }

  availableLocales() {
    return Array.from(new Set([...Object.keys(this.catalogs), ...Object.keys(this.bundled)])).sort();
  }

  // tr(key) / tr(key, { name }) / tr(key, { count })
  //
  // A missing key returns the key itself: an untranslated string then shows up
  // as `menu.play` on screen, which is visible in a screenshot, rather than
  // rendering blank or throwing.
  tr(key, vars) {
    if (!this.enabled) return key;
    if (typeof key !== 'string' || key === '') {
      throw new Error('Fractal.translations.tr: key must be a non-empty string');
    }

    if (vars && vars.count !== undefined) {
      const plural = this._raw(`${key}.${vars.count === 1 ? 'one' : 'other'}`);
      if (plural !== undefined) return interpolate(plural, vars);
    }

    const value = this._raw(key);
    return value === undefined ? key : interpolate(value, vars);
  }

  async sync() {
    if (!this.enabled) return [];
    return Promise.all(this.locales.map((l) => this.syncLocale(l)));
  }

  async syncLocale(locale) {
    if (!this.enabled) return { locale, status: 'disabled' };
    if (!locale) throw new Error('Fractal.translations.syncLocale: locale is required');
    if (!this.fetchImpl) return { locale, status: 'unsupported' };

    const url = `${this.apiUrl}/api/v1/translations/sync?locale=${encodeURIComponent(locale)}`;
    const headers = { 'X-API-Key': this.apiKey };
    if (this.etags[locale]) headers['If-None-Match'] = this.etags[locale];

    let response;
    try {
      response = await this.fetchImpl(url, { method: 'GET', headers });
    } catch (err) {
      // Offline: the cache already loaded in the constructor stays in force.
      return { locale, status: 'failed', error: String(err) };
    }

    if (response.status === 304) {
      if (!this.catalogs[locale]) {
        // An ETag with no cache behind it can never resolve; clear it so the
        // next sync is a full fetch instead of 304-ing forever against nothing.
        delete this.etags[locale];
        writeJSON(KEYS.translationEtags, this.etags);
        return { locale, status: 'stale-etag-cleared' };
      }
      return { locale, status: 'unchanged', count: Object.keys(this.catalogs[locale]).length };
    }

    if (!response.ok) {
      return { locale, status: 'failed', code: response.status };
    }

    let body;
    try {
      body = await response.json();
    } catch {
      return { locale, status: 'unparseable' };
    }
    if (!body || typeof body.translations !== 'object' || body.translations === null) {
      return { locale, status: 'malformed' };
    }

    this.catalogs[locale] = body.translations;
    writeJSON(KEYS.translations, this.catalogs);

    const etag = (response.headers && typeof response.headers.get === 'function' && response.headers.get('etag')) || body.etag;
    if (etag) {
      this.etags[locale] = etag;
      writeJSON(KEYS.translationEtags, this.etags);
    }

    return { locale, status: 'synced', count: Object.keys(body.translations).length };
  }

  _raw(key) {
    const synced = this.catalogs[this.locale];
    if (synced && synced[key] !== undefined) return synced[key];
    const bundled = this.bundled[this.locale];
    if (bundled && bundled[key] !== undefined) return bundled[key];
    return undefined;
  }
}

// %{name} placeholders, the same spelling the Godot and LÖVE ports use, so a
// string written for one SDK works in another. An unknown placeholder is left
// visible rather than blanked, so a missing variable is obvious on screen.
function interpolate(template, vars) {
  if (!vars) return template;
  return template.replace(/%\{(\w+)\}/g, (match, name) =>
    vars[name] === undefined ? match : String(vars[name])
  );
}
