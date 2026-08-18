import { FractalAnalytics } from './src/fractal-analytics.js';

// Headless prod smoke test for the JavaScript SDK.
//
// Run with:
//   FRACTAL_API_KEY=<key> node test_prod.mjs
//
// Optional:
//   FRACTAL_COLLECTOR  defaults to https://collector.getfractal.dev
//
// The key is read from the environment, never hardcoded — this file points at
// the production collector, and a committed key is a live credential. The
// Godot SDK's test_prod.gd has always taken it this way.
const PROJECT_API_KEY = process.env.FRACTAL_API_KEY;
if (!PROJECT_API_KEY) {
  console.error('FRACTAL_API_KEY is required. Run: FRACTAL_API_KEY=<key> node test_prod.mjs');
  process.exit(1);
}

const COLLECTOR = process.env.FRACTAL_COLLECTOR || 'https://collector.getfractal.dev';
const ENDPOINT = `${COLLECTOR}/v1/batch`;

const analytics = new FractalAnalytics();

analytics.init({
  apiKey: PROJECT_API_KEY,
  endpoint: ENDPOINT,
  playerId: 'sdk-test-player-001',
  debug: true,
  flushIntervalMs: 60000, // don't auto-flush, we'll do it manually
  batchSize: 100,
  captureErrors: false,
  trackBreadcrumbs: false,
});

// Track a few test events
analytics.track('sdk_test_event', {
  source: 'js_sdk_test_script',
  message: 'Hello from the real JS SDK!',
  node_version: process.version,
});

analytics.track('run_start', {
  character: 'Mage',
  difficulty: 'hard',
});

analytics.track('run_end', {
  character: 'Mage',
  floors_reached: 10,
  score: 5000,
  duration_seconds: 600,
  victory: true,
  enemies_killed: 80,
  gold_earned: 500,
  items_collected: 12,
});

console.log('\n--- Flushing events to prod ---');
await analytics.flush();
await analytics.shutdown();
console.log('Done.');
