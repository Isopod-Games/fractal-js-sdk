/**
 * Tests for Fractal Analytics JS SDK
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FractalAnalytics } from '../src/fractal-analytics.js';

describe('FractalAnalytics', () => {
  let analytics;

  beforeEach(() => {
    // The SDK persists a session marker and an error queue to localStorage
    // now, so state must be reset between tests or init() will restore a
    // previous test's queue and start draining it mid-assertion.
    localStorage.clear();
    analytics = new FractalAnalytics();
    // Reset fetch mock
    global.fetch = vi.fn().mockResolvedValue({ status: 202 });
    vi.useFakeTimers();
  });

  afterEach(async () => {
    if (analytics.initialized) {
      await analytics.shutdown();
    }
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  // Task 1: _flushErrors retry storm
  describe('_flushErrors retry storm prevention', () => {
    it('does not start a second flush while a retry is pending', async () => {
      global.fetch = vi.fn().mockRejectedValue(new Error('network error'));
      analytics.init({
        apiKey: 'k',
        endpoint: 'http://test/v1/batch',
        captureErrors: true,
        maxRetries: 1,
        retryDelays: [100]
      });
      analytics.errorBuffer = [{ error_type: 'TestError', message: 'oops' }];

      analytics._flushErrors();
      // Advance by 0ms to flush pending microtasks (fetch rejection) without
      // firing the 100ms retry timer — keeps isFlushingErrors=true.
      await vi.advanceTimersByTimeAsync(0);

      // isFlushingErrors should still be true during retry window
      expect(analytics.isFlushingErrors).toBe(true);
      // fetch was called once, not twice
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('_flushErrors 402 feature-gate handling', () => {
    it('drops the buffer, warns once, and stops retrying on 402', async () => {
      global.fetch = vi.fn().mockResolvedValue({ status: 402 });
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      analytics.init({
        apiKey: 'k',
        endpoint: 'http://test/v1/batch',
        captureErrors: true
      });
      analytics.errorBuffer = [{ error_type: 'GatedError', message: 'nope' }];

      await analytics._flushErrors();

      expect(analytics.errorBuffer).toHaveLength(0);
      expect(analytics._errorTrackingGated).toBe(true);
      expect(analytics.isFlushingErrors).toBe(false);
      expect(errorSpy).toHaveBeenCalledTimes(1);

      // Further captures must not POST again — the gate is permanent for the session.
      analytics.captureError(new Error('second gated error'));
      await vi.advanceTimersByTimeAsync(0);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(analytics.errorBuffer).toHaveLength(0);
    });
  });

  // Task 2: null check for _prevOnUnhandledRejection
  describe('shutdown unhandledrejection listener cleanup', () => {
    it('does not remove unhandledrejection listener when captureErrors is false', async () => {
      const removeSpy = vi.spyOn(window, 'removeEventListener');
      analytics.init({ apiKey: 'k', endpoint: 'http://test/v1/batch', captureErrors: false });
      await analytics.shutdown();
      expect(removeSpy).not.toHaveBeenCalledWith('unhandledrejection', expect.anything());
    });
  });

  // Task 2 (plan): _handleUnload error buffer flush
  describe('_handleUnload error buffer flush', () => {
    it('sends errorBuffer via keepalive fetch on page unload', () => {
      analytics.init({
        apiKey: 'k',
        endpoint: 'http://test/v1/batch',
        captureErrors: true
      });

      // Put an error in the buffer
      analytics.errorBuffer = [{ error_type: 'CrashError', message: 'boom' }];
      analytics.bufferCount = 0; // no analytics events, so unload would skip without fix

      analytics._handleUnload();

      // fetch should have been called for the errors endpoint
      const calls = fetch.mock.calls;
      const errorCall = calls.find(c => c[0].includes('/v1/errors'));
      expect(errorCall).toBeDefined();
      expect(errorCall[1].keepalive).toBe(true);

      const body = JSON.parse(errorCall[1].body);
      expect(body.errors).toHaveLength(1);
      expect(body.errors[0].error_type).toBe('CrashError');
    });

    it('clears errorBuffer after keepalive send', () => {
      analytics.init({
        apiKey: 'k',
        endpoint: 'http://test/v1/batch',
        captureErrors: true
      });
      analytics.errorBuffer = [{ error_type: 'E', message: 'm' }];
      analytics.bufferCount = 0;

      analytics._handleUnload();

      expect(analytics.errorBuffer).toHaveLength(0);
    });
  });

  // Task 5: click/popstate listener leak
  describe('breadcrumb listener cleanup', () => {
    it('removes click and popstate listeners on shutdown', async () => {
      const addSpy = vi.spyOn(window, 'addEventListener');
      const removeSpy = vi.spyOn(window, 'removeEventListener');

      analytics.init({ apiKey: 'k', endpoint: 'http://test/v1/batch', captureErrors: true });
      await analytics.shutdown();

      const clicksAdded = addSpy.mock.calls.filter(c => c[0] === 'click').length;
      const clicksRemoved = removeSpy.mock.calls.filter(c => c[0] === 'click').length;
      expect(clicksRemoved).toBe(clicksAdded);
    });
  });

  // Hardware context fields
  describe('_collectEnvironment hardware fields', () => {
    it('reads cpu_cores from navigator.hardwareConcurrency', () => {
      Object.defineProperty(navigator, 'hardwareConcurrency', { value: 8, configurable: true, writable: true });
      analytics.init({ apiKey: 'k', endpoint: 'http://test/v1/batch' });
      const env = analytics._collectEnvironment();
      expect(env.cpu_cores).toBe(8);
    });

    it('reads memory_mb from navigator.deviceMemory converted to MB', () => {
      Object.defineProperty(navigator, 'deviceMemory', { value: 4, configurable: true, writable: true });
      analytics.init({ apiKey: 'k', endpoint: 'http://test/v1/batch' });
      const env = analytics._collectEnvironment();
      expect(env.memory_mb).toBe(4096);
    });

    it('returns empty string for cpu_model (unavailable in browsers)', () => {
      analytics.init({ apiKey: 'k', endpoint: 'http://test/v1/batch' });
      expect(analytics._collectEnvironment().cpu_model).toBe('');
    });

    it('returns empty string for gpu_model when WebGL is unavailable', () => {
      analytics.init({ apiKey: 'k', endpoint: 'http://test/v1/batch' });
      analytics._cachedGPU = undefined;
      // jsdom has no WebGL support — _detectGPU should return ''
      expect(analytics._collectEnvironment().gpu_model).toBe('');
    });

    it('reads gpu_model from WebGL UNMASKED_RENDERER_WEBGL', () => {
      const mockExt = { UNMASKED_RENDERER_WEBGL: 37446 };
      const mockCtx = {
        getExtension: vi.fn().mockReturnValue(mockExt),
        getParameter: vi.fn().mockReturnValue('NVIDIA GeForce RTX 4090'),
      };
      const mockCanvas = { getContext: vi.fn().mockReturnValue(mockCtx) };
      vi.spyOn(document, 'createElement').mockReturnValueOnce(mockCanvas);

      analytics.init({ apiKey: 'k', endpoint: 'http://test/v1/batch' });
      analytics._cachedGPU = undefined; // force re-detection
      const env = analytics._collectEnvironment();
      expect(env.gpu_model).toBe('NVIDIA GeForce RTX 4090');
    });

    it('returns empty string for gpu_model when WebGL throws', () => {
      const mockCanvas = { getContext: vi.fn().mockImplementation(() => { throw new Error('WebGL blocked'); }) };
      vi.spyOn(document, 'createElement').mockReturnValueOnce(mockCanvas);

      analytics.init({ apiKey: 'k', endpoint: 'http://test/v1/batch' });
      analytics._cachedGPU = undefined;
      expect(analytics._collectEnvironment().gpu_model).toBe('');
    });

    it('caches gpu_model after first detection', () => {
      analytics.init({ apiKey: 'k', endpoint: 'http://test/v1/batch' });
      analytics._cachedGPU = undefined;
      const createSpy = vi.spyOn(document, 'createElement');
      analytics._collectEnvironment();
      analytics._collectEnvironment();
      const canvasCalls = createSpy.mock.calls.filter(c => c[0] === 'canvas').length;
      expect(canvasCalls).toBe(1); // only created once
    });
  });

  describe('_flushErrors includes hardware in context', () => {
    it('sends cpu_cores and memory_mb in payload context', async () => {
      Object.defineProperty(navigator, 'hardwareConcurrency', { value: 4, configurable: true, writable: true });
      Object.defineProperty(navigator, 'deviceMemory', { value: 2, configurable: true, writable: true });

      analytics.init({ apiKey: 'k', endpoint: 'http://test/v1/batch', captureErrors: true });
      analytics.errorBuffer = [{ error_type: 'TestError', message: 'test' }];
      await analytics._flushErrors();

      const body = JSON.parse(fetch.mock.calls[0][1].body);
      expect(body.context.cpu_cores).toBe(4);
      expect(body.context.memory_mb).toBe(2048);
      expect(body.context.cpu_model).toBe('');
      expect('gpu_model' in body.context).toBe(true);
    });
  });
});
