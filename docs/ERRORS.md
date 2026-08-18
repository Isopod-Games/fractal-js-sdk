# Error tracking

The JavaScript SDK implements layers 1 to 3 of
[CRASH_PROTOCOL.md](https://github.com/Isopod-Games/fractal-sdk-protocol/blob/main/CRASH_PROTOCOL.md),
so a browser game produces the same error shapes as a Godot or LÖVE one.

| Layer | Catches | Storage key |
| --- | --- | --- |
| 1. In-process handler | Any uncaught error or rejection | `fractal:crash_report` |
| 2. Heartbeat session marker | Tab kill, OOM kill, browser crash, force quit | `fractal:session` |
| 3. Persistent queue | A tab that dies between the write and the POST | `fractal:errors_queue` |

Layer 4, native minidumps, does not apply: a page has no native crash handler
to install.

## API

```js
Fractal.errors.addBreadcrumb('opened the shop', 'ui', 'info');
Fractal.errors.setUser('player-123');
Fractal.errors.setTag('build', 'release');

Fractal.errors.captureError(new Error('item missing'), {
  severity: 'error',   // fatal | error | warning | info
  handled: true,
  extra: { itemId: 99 }
});

Fractal.errors.captureMessage('reached the boss', 'info');
```

## Layer 2 — why a heartbeat

`window.onerror` only sees errors the page lives through. It cannot see the tab
being killed, the browser being force quit, or the renderer running out of
memory — the page simply stops existing, and no handler runs.

So the SDK writes `fractal:session` with `clean: false` on init, refreshes it
every 10 seconds with the current breadcrumbs, user and tags, and sets
`clean: true` only on a graceful shutdown. A marker found on the next load
still saying `false` becomes one `AbnormalShutdown` event carrying the dead
session's context.

If both a crash report and an unclean marker are present, the crash report
wins: it carries more detail.

## Layer 3 — write before send

Every error is written to `fractal:errors_queue` **before** the POST and
cleared only on a 2xx. A tab that dies mid-submission therefore loses nothing;
the next load restores the queue and retries.

The queue caps at 100 entries and drops the oldest first.

## Storage can fail, and that is handled

The browser is the one platform where persistence fails for reasons unrelated
to the SDK: Safari private mode throws on write, users disable storage, and
quota is finite. Every storage call is total — it returns `false` or `null`
rather than throwing into game code — but it is never silent: a failure is
logged. Corrupt JSON is discarded and removed so it cannot wedge every later
load.

## Feature gating: HTTP 402

`/v1/errors` is limited to plans that include error tracking. On a plan without
it, the collector answers `402`. The SDK treats that as **permanent**: it logs
once, drops the payload, and suppresses further error sends for the rest of the
session. The gate does not lift until the plan is upgraded, so retrying would
only burn requests.
