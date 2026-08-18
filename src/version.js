// SDK version and the runtime discriminator every payload carries.
//
// Kept in lockstep with VERSION and package.json by ci/check_version_sync.sh.

export const SDK_VERSION = '1.1.0';

// The engine-neutral discriminator from CRASH_PROTOCOL.md. `name` is a stable
// lowercase string; `version` is what the host reports. In a browser there is
// no engine version to report, so the spec's own example uses "browser".
export function runtime() {
  let version = 'browser';
  if (typeof navigator !== 'undefined' && navigator.userAgent) {
    version = navigator.userAgent.slice(0, 120);
  }
  return { name: 'js', version };
}
