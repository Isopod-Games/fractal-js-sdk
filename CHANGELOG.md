# Changelog — Fractal SDK for JavaScript

## 1.1.0

Brings the JavaScript SDK up to parity with the Godot and LÖVE ports.

- **Protocol compliance.** Every outbound payload now carries `sdk_version`,
  which `CRASH_PROTOCOL.md` requires and says must never be omitted. It was
  absent from all three payload contexts.
- **Layer 1** — an unhandled error is persisted to `fractal:crash_report` and
  replayed as `UnhandledCrash` on the next load.
- **Layer 2** — a heartbeat session marker at `fractal:session` catches what
  `window.onerror` cannot see: a tab kill, an OOM kill, a browser crash, a
  force quit. The next load reports it as `AbnormalShutdown` with the dead
  session's breadcrumbs, user and tags.
- **Layer 3** — errors are written to `fractal:errors_queue` before the POST
  and cleared only on a 2xx, capped at 100 with FIFO drop.
- **Translations sync** — per-locale fetch with ETag caching and 304 handling,
  a `tr()` runtime with `%{name}` interpolation and one/other plurals, and
  cache-then-bundled fallback so an offline player still sees translated text.
- **A `Fractal` facade** exposing `analytics`, `errors` and `translations`,
  matching the other ports. The existing `analytics` singleton is unchanged,
  so games already calling `analytics.init(...)` need no changes.
- **A sample game** under `example-game/`, sharing the LÖVE sample's event
  vocabulary, which doubles as the integration-test target.
- **Tests**: 48, of which 14 drive the SDK against a real HTTP server and
  assert the actual bytes on the wire.
- **A CI lane.** The SDK's tests were previously never run by `bin/ci`.

### Security

`test_prod.mjs` had a live production API key hardcoded on line 3. It now
reads `FRACTAL_API_KEY` from the environment and exits if it is absent. **That
key must be rotated** — removing it from the file does not revoke it.

## 1.0.1

Analytics: batched delivery, offline persistence, sampling, and error capture.
