# Fractal SDK for JavaScript

> **This repository is a mirror.** It is generated from Fractal's monorepo,
> which is where development happens. Edits made here are overwritten by the
> next sync, and pull requests cannot be merged directly — please open an
> issue describing the change instead.

Connects your web or browser game to [Fractal](https://github.com/Isopod-Games).

Fractal is a platform for game developers. This SDK gives you analytics, error
tracking, and live translations. It has no dependencies, and it batches events
for you.

Fractal does more than what this SDK covers. Playtesting, alerts, CRM, and asset
tracking all live in the dashboard.

> **1.1.0 brings this SDK to parity with the Godot and LÖVE ports:** crash
> layers 1–3, translations sync, and a `Fractal` facade. The existing
> `analytics.init(...)` API is unchanged. See [CHANGELOG.md](CHANGELOG.md).

## Features

- **Zero Dependencies**: Pure JavaScript, works in any modern browser
- **Crash capture**: unhandled errors replayed on the next load, plus a
  heartbeat session marker that catches tab kills and browser crashes
  `window.onerror` cannot see. See [docs/ERRORS.md](docs/ERRORS.md)
- **Live translations**: ETag-cached sync with offline fallback. See [docs/TRANSLATIONS.md](docs/TRANSLATIONS.md)
- **High Performance**: Pre-allocated circular buffer, zero GC pressure during tracking
- **Automatic Batching**: Events batched for efficient network usage (time-based and size-based)
- **Offline Support**: Events persist to localStorage and retry on reconnection
- **Guaranteed Delivery**: Uses `keepalive` fetch to ensure events are sent even on page unload
- **Client-Side Sampling**: Configurable per-event-type sampling for high-frequency events
- **Non-blocking**: All network operations are async with exponential backoff retry
- **TypeScript Ready**: Written in vanilla JS, works great with TypeScript

## Installation

### Option 1: ES Module (Recommended)

```javascript
import { analytics } from './fractal-analytics.js';

analytics.init({
  apiKey: 'your-api-key-here',
  endpoint: 'https://collector.example.com/v1/batch'
});
```

### Option 2: Script Tag

```html
<script src="fractal-analytics.js"></script>
<script>
  analytics.init({
    apiKey: 'your-api-key-here',
    endpoint: 'https://collector.example.com/v1/batch'
  });
</script>
```

### Option 3: NPM (Coming Soon)

```bash
npm install @fractal/analytics
```

## Quick Start

```javascript
import { analytics } from '@fractal/analytics';

// Initialize (do this once on app startup)
analytics.init({
  apiKey: 'your-api-key',
  endpoint: 'https://collector.your-domain.com/v1/batch',
  playerId: 'user-123', // Optional, auto-generated if not provided
  debug: true // Enable for development
});

// Track events
analytics.track('page_view', {
  page: '/home',
  referrer: document.referrer
});

analytics.track('button_click', {
  button_id: 'signup',
  location: 'navbar'
});

// Manually flush (optional, happens automatically)
await analytics.flush();

// Cleanup on app shutdown (optional)
analytics.shutdown();
```

## Configuration Options

```javascript
analytics.init({
  // Required
  apiKey: 'your-api-key',           // Your Fractal API key
  endpoint: 'https://...',          // Collector endpoint URL

  // Optional
  playerId: 'user-123',             // Unique user ID (auto-generated if omitted)
  bufferSize: 500,                  // Event buffer size (default: 500)
  batchSize: 100,                   // Events per batch (default: 100)
  flushIntervalMs: 10000,           // Flush interval in ms (default: 10000)
  maxRetries: 3,                    // Max retry attempts (default: 3)
  retryDelays: [1000, 3000, 9000],  // Retry delays in ms (default: exponential)
  samplingRates: {                  // Per-event sampling (0-100, default: 100)
    'position_update': 10,          // Sample 10% of position_update events
    'mouse_move': 5                 // Sample 5% of mouse_move events
  },
  debug: false                      // Enable debug logging (default: false)
});
```

## API Reference

### `init(options)`

Initialize the analytics client. Must be called before tracking events.

**Parameters:**
- `options.apiKey` (string, required): Your Fractal API key
- `options.endpoint` (string, required): Collector endpoint URL
- `options.playerId` (string, optional): Unique player/user identifier
- `options.bufferSize` (number, optional): Event buffer size (default: 500)
- `options.batchSize` (number, optional): Events per batch (default: 100)
- `options.flushIntervalMs` (number, optional): Flush interval in ms (default: 10000)
- `options.samplingRates` (object, optional): Per-event-type sampling rates (0-100)
- `options.debug` (boolean, optional): Enable debug logging (default: false)

### `track(eventType, payload)`

Track an event.

**Parameters:**
- `eventType` (string, required): Event type identifier
- `payload` (object, optional): Event data

**Example:**
```javascript
analytics.track('level_complete', {
  level: 5,
  score: 1500,
  duration_seconds: 120,
  character: 'wizard'
});
```

### `flush()`

Manually flush pending events. Returns a Promise.

**Example:**
```javascript
await analytics.flush();
```

### `shutdown()`

Shutdown the analytics client, flush pending events, and clean up resources.

**Example:**
```javascript
analytics.shutdown();
```

## Usage Examples

### Single Page Application

```javascript
import { analytics } from '@fractal/analytics';

// Initialize on app mount
analytics.init({
  apiKey: process.env.FRACTAL_API_KEY,
  endpoint: 'https://collector.example.com/v1/batch',
  playerId: getUserId(), // Your user ID logic
  debug: process.env.NODE_ENV === 'development'
});

// Track page views (React Router example)
useEffect(() => {
  analytics.track('page_view', {
    path: location.pathname,
    title: document.title
  });
}, [location.pathname]);

// Track user actions
function handleCheckout() {
  analytics.track('checkout_started', {
    cart_value: getCartTotal(),
    item_count: cart.length
  });
  // ... checkout logic
}
```

### Browser Game

```javascript
import { analytics } from '@fractal/analytics';

analytics.init({
  apiKey: 'your-api-key',
  endpoint: 'https://collector.example.com/v1/batch',
  samplingRates: {
    'position_update': 10,  // Sample 10% of frequent events
    'frame_render': 1       // Sample 1% of very frequent events
  }
});

// Game events
analytics.track('game_start', {
  difficulty: 'hard',
  character: 'warrior'
});

analytics.track('enemy_kill', {
  enemy_type: 'goblin',
  weapon: 'sword',
  damage: 50
});

analytics.track('level_complete', {
  level: 5,
  time_elapsed: 300,
  score: 15000
});
```

## Client-Side Sampling

For high-frequency events, use client-side sampling to reduce data volume:

```javascript
analytics.init({
  apiKey: 'your-api-key',
  endpoint: 'https://collector.example.com/v1/batch',
  samplingRates: {
    // Tier 1: Critical events (100% - never sampled)
    'purchase': 100,
    'signup': 100,
    'error': 100,

    // Tier 2: Important events (50% sampled)
    'button_click': 50,
    'page_view': 50,

    // Tier 3: High-frequency events (heavily sampled)
    'scroll': 10,
    'mouse_move': 5,
    'position_update': 1
  }
});
```

Sampling is deterministic per player - the same player will always be sampled the same way.

## Performance

The SDK is optimized for high-performance scenarios:

- **Pre-allocated buffers**: Zero GC pressure during event tracking
- **Batch flushing**: Network requests batched (10s intervals or 100 events)
- **Async operations**: All network I/O is non-blocking
- **Minimal overhead**: `track()` calls complete in <0.02ms

**Performance characteristics:**
- Memory footprint: ~120KB
- `track()` call: <0.02ms
- Network overhead: ~0.5 KB/sec (vs typical game traffic of 50+ KB/sec)

## Browser Support

- Chrome/Edge 60+
- Firefox 60+
- Safari 12+
- All modern browsers with ES6 support

Requires:
- `fetch` API
- `localStorage`
- ES6 classes and arrow functions

## Troubleshooting

### Events not appearing in dashboard

1. **Check API key**: Verify your API key is correct
2. **Check endpoint**: Ensure the collector endpoint URL is correct
3. **Check CORS**: The collector must allow requests from your domain
4. **Check browser console**: Enable `debug: true` to see detailed logs
5. **Verify network**: Look for POST requests to `/v1/batch` in Network tab

### High memory usage

- Reduce `bufferSize` (default: 500)
- Increase `batchSize` for more frequent flushing (default: 100)
- Use client-side sampling for high-frequency events

### Events lost on page unload

The SDK uses `keepalive` fetch to ensure delivery. If events are still lost:
- Call `analytics.flush()` before navigation
- Check browser support for `keepalive` (requires modern browser)
- Enable `debug: true` to verify events are being sent

## License

MIT

## Contributing

See the [main Fractal repository](https://github.com/jmperez127/fractal) for contribution guidelines.

## Support

- Documentation: https://fractal-analytics.dev/docs
- Issues: https://github.com/jmperez127/fractal/issues
- Discord: https://discord.gg/fractal-analytics


## The `Fractal` facade

Matching the Godot and LÖVE ports:

```js
import Fractal from './src/fractal.js';

Fractal.configure({ apiKey: '...', endpoint: 'https://collector.getfractal.dev/v1/batch' });

Fractal.analytics.track('level_complete', { level: 5 });
Fractal.errors.captureError(new Error('boom'));
Fractal.translations.tr('menu.play');
```

The `analytics` singleton still works exactly as before; this is an additional
entry point, not a replacement.

## Sample game

`example-game/` is a small clicker that exercises analytics, error capture and
the queue readout. It shares the LÖVE sample's event vocabulary, so the two
SDKs stay directly comparable.

```bash
npx serve .        # then open example-game/index.html
```

Its logic is deliberately DOM-free (`example-game/game.js`), so the integration
tests drive the exact same glue the browser uses.

## Tests

```bash
npm test
```

48 tests. 14 of them are integration tests that start a real HTTP server and
assert the actual bytes the SDK puts on the wire, batch shape, `sdk_version`,
the `/v1/errors` envelope, `AbnormalShutdown` replay, the 402 gate, and ETag
handling, rather than stubbing `fetch`.

## Prod smoke test

```bash
FRACTAL_API_KEY=<key> node test_prod.mjs
```

The key comes from the environment. It is never committed.
