// Namespaced localStorage access.
//
// The browser is the one platform where persistence can fail for reasons that
// have nothing to do with the SDK: Safari private mode throws on write, users
// disable storage, and quota is finite. Every call here is therefore
// total — it reports failure rather than throwing into game code — but it
// never fails *silently*: the caller gets false/null and logs it.
//
// Keys match CRASH_PROTOCOL.md: fractal:session, fractal:errors_queue,
// fractal:crash_report.

export const KEYS = {
  session: 'fractal:session',
  errorsQueue: 'fractal:errors_queue',
  crashReport: 'fractal:crash_report',
  analyticsQueue: 'fractal:analytics_queue',
  playerId: 'fractal:player_id',
  translations: 'fractal:translations',
  translationEtags: 'fractal:translation_etags'
};

function backing() {
  try {
    if (typeof localStorage === 'undefined' || localStorage === null) return null;
    return localStorage;
  } catch {
    // Accessing localStorage itself throws in some privacy modes.
    return null;
  }
}

export function isAvailable() {
  const store = backing();
  if (!store) return false;
  try {
    const probe = '__fractal_probe__';
    store.setItem(probe, '1');
    store.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

export function readJSON(key) {
  const store = backing();
  if (!store) return null;
  let raw;
  try {
    raw = store.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    // Corrupt state must not wedge startup, but it must be visible.
    console.warn(`[Fractal] discarding corrupt ${key}`);
    remove(key);
    return null;
  }
}

// Returns true on success. A quota failure is reported, not thrown.
export function writeJSON(key, value) {
  const store = backing();
  if (!store) return false;
  try {
    store.setItem(key, JSON.stringify(value));
    return true;
  } catch (err) {
    console.warn(`[Fractal] could not persist ${key}: ${err && err.name}`);
    return false;
  }
}

export function remove(key) {
  const store = backing();
  if (!store) return;
  try {
    store.removeItem(key);
  } catch {
    // Nothing useful to do; the caller treats it as gone either way.
  }
}
