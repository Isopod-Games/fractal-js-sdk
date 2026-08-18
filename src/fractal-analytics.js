/**
 * Fractal Analytics JavaScript SDK
 *
 * Production-ready analytics client for web applications and games.
 *
 * Features:
 * - Pre-allocated circular buffer (zero GC pressure)
 * - Configurable client-side sampling
 * - Automatic batch flushing (time-based and size-based)
 * - Exponential backoff retry logic
 * - localStorage persistence for offline support
 * - Keepalive fetch for guaranteed delivery on page unload
 *
 * @version 1.0.0
 * @license MIT
 */

// Default configuration
const DEFAULT_CONFIG = {
  bufferSize: 500,
  batchSize: 100,
  flushIntervalMs: 10000,
  maxRetries: 3,
  retryDelays: [1000, 3000, 9000],
  storageKey: 'fractal_analytics_pending',
  debug: false,
  samplingRates: {}, // Optional per-event-type sampling rates (0-100)
  captureErrors: true, // Automatically capture unhandled errors
  trackBreadcrumbs: true, // Track console logs and user interactions
  maxBreadcrumbs: 20, // Max breadcrumbs to keep in memory
  errorsEndpoint: null // Override for errors endpoint (defaults to main endpoint with /errors)
};

import { SDK_VERSION, runtime as sdkRuntime } from './version.js';
import { SessionMarker, buildAbnormalShutdown } from './session-marker.js';
import { ErrorQueue } from './error-queue.js';
import { KEYS, readJSON, writeJSON, remove as removeStored } from './storage.js';

export class FractalAnalytics {
  constructor() {
    this.config = null;
    this.apiKey = null;
    this.endpoint = null;
    this.playerId = null;
    this.sessionId = null;
    this.playerSampleBucket = 0;
    this.initialized = false;
    this.debug = false;

    // Pre-allocated circular buffer
    this.buffer = null;
    this.bufferHead = 0;
    this.bufferTail = 0;
    this.bufferCount = 0;

    // Flush state
    this.flushTimer = null;
    this.isFlushing = false;

    // Session tracking
    this.sessionStartTime = Date.now();

    // Error capture state
    this.errorBuffer = [];
    this.isFlushingErrors = false;
    // Set permanently once the collector returns 402 (plan lacks error_tracking).
    // Stops all further captures/flushes for the rest of the session — no retry
    // storm against a gate that won't lift until the developer upgrades.
    this._errorTrackingGated = false;
    this.breadcrumbs = [];
    this._prevOnError = null;
    this._prevOnUnhandledRejection = null;
    this._origConsoleMethods = null;
    this._handleClick = null;
    this._handlePopstate = null;

    // GPU model cache: undefined = not yet detected, '' = unavailable
    this._cachedGPU = undefined;

    // Bind methods for event listeners
    this._handleUnload = this._handleUnload.bind(this);
    this._handleVisibilityChange = this._handleVisibilityChange.bind(this);
    this._handleUnhandledRejection = this._handleUnhandledRejection.bind(this);
  }

  /**
   * Initialize the analytics client
   *
   * @param {Object} options - Configuration options
   * @param {string} options.apiKey - Fractal API key
   * @param {string} options.endpoint - Collector endpoint URL
   * @param {string} [options.playerId] - Unique player/user identifier (auto-generated if not provided)
   * @param {number} [options.bufferSize=500] - Event buffer size
   * @param {number} [options.batchSize=100] - Events per batch
   * @param {number} [options.flushIntervalMs=10000] - Flush interval in milliseconds
   * @param {Object} [options.samplingRates={}] - Per-event-type sampling rates (0-100)
   * @param {boolean} [options.debug=false] - Enable debug logging
   *
   * @example
   * analytics.init({
   *   apiKey: 'your-api-key',
   *   endpoint: 'https://collector.example.com/v1/batch',
   *   playerId: 'user-123',
   *   debug: true
   * });
   */
  init(options) {
    if (this.initialized) {
      console.warn('[Fractal] Already initialized');
      return;
    }

    const { apiKey, endpoint, playerId, ...configOptions } = options;

    if (!apiKey) {
      throw new Error('[Fractal] API key is required');
    }

    if (!endpoint) {
      throw new Error('[Fractal] Endpoint URL is required');
    }

    this.apiKey = apiKey;
    this.endpoint = endpoint;
    this.config = { ...DEFAULT_CONFIG, ...configOptions };
    this.debug = this.config.debug;

    // Generate or use provided player ID
    this.playerId = playerId || this._getOrCreatePlayerId();

    // Generate session ID
    this.sessionId = this._generateSessionId();

    // Calculate player sample bucket for deterministic sampling
    this.playerSampleBucket = this._hashPlayerId(this.playerId) % 100;

    // Initialize buffer
    this.buffer = new Array(this.config.bufferSize);

    // Restore pending events from localStorage
    this._restorePending();

    // Start flush timer
    this.flushTimer = setInterval(
      () => this._flushBatch(),
      this.config.flushIntervalMs
    );

    // Register unload handlers (with environment checks for Workers/Node.js)
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', this._handleUnload);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this._handleVisibilityChange);
    }

    // Set up error capture and breadcrumb tracking
    if (typeof window !== 'undefined') {
      if (this.config.trackBreadcrumbs) {
        this._setupBreadcrumbs();
      }
      if (this.config.captureErrors) {
        this._setupErrorCapture();
      }
    }

    this.initialized = true;

    // Crash-protocol layers 1 to 3. Done after initialized = true so a replayed
    // error from the previous page can go through the normal capture path.
    if (this.config.captureErrors) {
      this._startCrashLayers();
    }

    if (this.debug) {
      console.log('[Fractal] Initialized', {
        playerId: this.playerId,
        sessionId: this.sessionId,
        sampleBucket: this.playerSampleBucket
      });
    }
  }

  /**
   * Track an event
   *
   * @param {string} eventType - Event type identifier
   * @param {Object} [payload={}] - Event payload data
   *
   * @example
   * analytics.track('level_complete', {
   *   level: 5,
   *   score: 1500,
   *   duration_seconds: 120
   * });
   */
  track(eventType, payload = {}) {
    if (!this.initialized) {
      console.warn('[Fractal] Not initialized, dropping event:', eventType);
      return;
    }

    // Client-side sampling
    if (!this._shouldSample(eventType)) {
      if (this.debug) {
        console.log('[Fractal] Sampled out:', eventType);
      }
      return;
    }

    // Validate payload
    if (!this._validatePayload(payload)) {
      console.warn('[Fractal] Invalid payload, dropping event:', eventType);
      return;
    }

    const event = {
      event_type: eventType,
      event_timestamp: new Date().toISOString(),
      payload
    };

    // Add to circular buffer
    this._enqueue(event);

    if (this.debug) {
      console.log('[Fractal] Tracked:', eventType, payload);
    }

    // Flush if buffer is full
    if (this.bufferCount >= this.config.batchSize) {
      this._flushBatch();
    }
  }

  /**
   * Manually flush pending events
   * @returns {Promise<void>}
   */
  flush() {
    return this._flushBatch();
  }

  /**
   * Capture an error manually
   *
   * @param {Error|string} error - Error object or message string
   * @param {Object} [options={}] - Options
   * @param {string} [options.severity='error'] - Severity: fatal|error|warning|info
   * @param {boolean} [options.handled=true] - Whether error was handled by app code
   * @param {Object} [options.extra={}] - Extra context data
   * @param {Object} [options.tags={}] - Tags for grouping/filtering
   */
  captureError(error, options = {}) {
    if (!this.initialized) {
      console.warn('[Fractal] Not initialized, dropping error');
      return;
    }

    if (this._errorTrackingGated) {
      return;
    }

    const errorType = error instanceof Error ? error.constructor.name : 'Error';
    const message = error instanceof Error ? error.message : String(error);
    const stackTrace = error instanceof Error ? (error.stack || '') : '';

    const event = {
      error_type: errorType,
      message,
      stack_trace: stackTrace,
      severity: options.severity || 'error',
      handled: options.handled !== undefined ? options.handled : true,
      extra: options.extra || {},
      breadcrumbs: [...this.breadcrumbs],
      tags: options.tags || {},
      runtime: sdkRuntime(),
      timestamp: new Date().toISOString()
    };

    // Layer 3: on disk before the POST, so a tab that dies mid-submission
    // loses nothing. Cleared only once the collector accepts it.
    if (this.errorQueue) this.errorQueue.add(event);

    this.errorBuffer.push(event);

    if (this.debug) {
      console.log('[Fractal] Captured error:', errorType, message);
    }

    this._flushErrors();
  }

  /**
   * Shutdown the analytics client
   * @returns {Promise<void>}
   */
  async shutdown() {
    if (!this.initialized) return;

    clearInterval(this.flushTimer);
    await this._flushBatch();
    await this._flushErrors();

    if (typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', this._handleUnload);
      if (this._prevOnError !== null) {
        window.onerror = this._prevOnError;
      }
      if (this._prevOnUnhandledRejection !== null) {
        window.removeEventListener('unhandledrejection', this._handleUnhandledRejection);
      }
      if (this._handleClick) {
        window.removeEventListener('click', this._handleClick);
        this._handleClick = null;
      }
      if (this._handlePopstate) {
        window.removeEventListener('popstate', this._handlePopstate);
        this._handlePopstate = null;
      }
    }

    if (this._origConsoleMethods) {
      ['log', 'warn', 'error'].forEach((level) => {
        console[level] = this._origConsoleMethods[level];
      });
      this._origConsoleMethods = null;
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._handleVisibilityChange);
    }

    this.initialized = false;

    if (this.debug) {
      console.log('[Fractal] Shutdown complete');
    }
  }

  // ==================== PRIVATE METHODS ====================

  _shouldSample(eventType) {
    const rate = this.config.samplingRates[eventType] || 100;
    return this.playerSampleBucket < rate;
  }

  // Every outbound payload carries sdk_version. CRASH_PROTOCOL.md is explicit
  // that the key is never omitted — an SDK predating the field sends "".
  _baseContext() {
    return {
      player_id: this.playerId,
      session_token: this.sessionId,
      platform: this._getPlatform(),
      app_version: this.config.appVersion || '',
      environment: this.config.environment || '',
      sdk_version: SDK_VERSION
    };
  }

  _getPlatform() {
    if (typeof navigator === 'undefined') {
      return 'server'; // Node.js, Workers without navigator
    }
    return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'mobile' : 'web';
  }

  _validatePayload(payload) {
    // Type check (objects only, not arrays)
    if (payload !== null && (typeof payload !== 'object' || Array.isArray(payload))) {
      return false;
    }

    // Size check (prevent oversized payloads)
    try {
      const serialized = JSON.stringify(payload);
      if (serialized.length > 100000) { // 100KB limit per event
        console.warn('[Fractal] Payload too large (>100KB)');
        return false;
      }
    } catch (error) {
      // Catches circular references and non-serializable data
      console.warn('[Fractal] Payload not serializable:', error.message);
      return false;
    }

    return true;
  }

  _validateEvent(event) {
    if (!event || typeof event !== 'object') {
      return false;
    }

    // Required fields
    if (typeof event.event_type !== 'string' || !event.event_type) {
      return false;
    }

    if (typeof event.event_timestamp !== 'string' || !event.event_timestamp) {
      return false;
    }

    // Validate payload if present
    if (event.payload !== undefined && !this._validatePayload(event.payload)) {
      return false;
    }

    return true;
  }

  _hashPlayerId(playerId) {
    let hash = 0;
    for (let i = 0; i < playerId.length; i++) {
      const char = playerId.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    return Math.abs(hash);
  }

  _generateSessionId() {
    return `${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
  }

  _getOrCreatePlayerId() {
    const storageKey = 'fractal_player_id';
    let playerId = null;

    try {
      playerId = localStorage.getItem(storageKey);

      if (!playerId) {
        playerId = `player_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
        localStorage.setItem(storageKey, playerId);
      }
    } catch (error) {
      // localStorage not available (private browsing, Workers, etc.)
      // Generate temporary ID that won't persist across sessions
      playerId = `player_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
      console.warn('[Fractal] localStorage not available, using temporary player ID');
    }

    return playerId;
  }

  _enqueue(event) {
    if (this.bufferCount >= this.config.bufferSize) {
      console.warn('[Fractal] Buffer full, dropping oldest event');
      this._dequeue();
    }

    this.buffer[this.bufferHead] = event;
    this.bufferHead = (this.bufferHead + 1) % this.config.bufferSize;
    this.bufferCount++;
  }

  _dequeue() {
    if (this.bufferCount === 0) return null;

    const event = this.buffer[this.bufferTail];
    this.buffer[this.bufferTail] = null;
    this.bufferTail = (this.bufferTail + 1) % this.config.bufferSize;
    this.bufferCount--;

    return event;
  }

  _peekAll() {
    const events = [];
    let index = this.bufferTail;
    let count = this.bufferCount;

    while (count > 0) {
      events.push(this.buffer[index]);
      index = (index + 1) % this.config.bufferSize;
      count--;
    }

    return events;
  }

  _clearBuffer() {
    // Null out array elements to allow garbage collection
    for (let i = 0; i < this.buffer.length; i++) {
      this.buffer[i] = null;
    }
    this.bufferHead = 0;
    this.bufferTail = 0;
    this.bufferCount = 0;
  }

  async _flushBatch(retryCount = 0) {
    if (this.isFlushing || this.bufferCount === 0) {
      return;
    }

    this.isFlushing = true;

    try {
      const events = this._peekAll();

      if (events.length === 0) {
        this.isFlushing = false;
        return;
      }

      const payload = {
        sent_at: new Date().toISOString(),
        context: this._baseContext(),
        events
      };

      if (this.debug) {
        console.log(`[Fractal] Flushing ${events.length} events...`);
      }

      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': this.apiKey
        },
        body: JSON.stringify(payload)
      });

      if (response.ok || response.status === 202) {
        // Success (200/202) - clear buffer
        this._clearBuffer();

        if (this.debug) {
          console.log(`[Fractal] Flush successful (${events.length} events)`);
        }
      } else {
        throw new Error(`Server responded with ${response.status}`);
      }
    } catch (error) {
      console.error('[Fractal] Flush failed:', error.message);

      // Retry with exponential backoff
      if (retryCount < this.config.maxRetries) {
        const delay = this.config.retryDelays[retryCount];
        console.log(`[Fractal] Retrying in ${delay}ms (attempt ${retryCount + 1}/${this.config.maxRetries})`);

        this.isFlushing = false;
        setTimeout(() => {
          this._flushBatch(retryCount + 1);
        }, delay);
      } else {
        console.warn('[Fractal] Max retries exceeded, persisting to localStorage');
        this._persistPending();
        this._clearBuffer();
        this.isFlushing = false;
      }

      return;
    }

    this.isFlushing = false;
  }

  _persistPending() {
    try {
      const events = this._peekAll();
      if (events.length === 0) return;

      localStorage.setItem(this.config.storageKey, JSON.stringify(events));

      if (this.debug) {
        console.log(`[Fractal] Persisted ${events.length} events to localStorage`);
      }
    } catch (error) {
      console.error('[Fractal] Failed to persist to localStorage:', error);
    }
  }

  _restorePending() {
    try {
      const stored = localStorage.getItem(this.config.storageKey);
      if (!stored) return;

      const events = JSON.parse(stored);
      if (!Array.isArray(events) || events.length === 0) return;

      // Validate each restored event
      for (const event of events) {
        if (this._validateEvent(event)) {
          this._enqueue(event);
        }
      }

      localStorage.removeItem(this.config.storageKey);

      if (this.debug) {
        console.log(`[Fractal] Restored ${events.length} events from localStorage`);
      }
    } catch (error) {
      console.error('[Fractal] Failed to restore from localStorage:', error);
    }
  }

  _handleUnload() {
    const hasErrors = this.config.captureErrors && this.errorBuffer.length > 0;
    if (this.bufferCount === 0 && !hasErrors) return;

    const events = this._peekAll();
    const payload = {
      sent_at: new Date().toISOString(),
      context: this._baseContext(),
      events
    };

    try {
      // fetch with keepalive ensures delivery even as page unloads
      fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': this.apiKey
        },
        body: JSON.stringify(payload),
        keepalive: true
      });

      // Clear buffer after successful send to prevent duplicates
      this._clearBuffer();

      if (this.debug) {
        console.log(`[Fractal] Sent ${events.length} events with keepalive`);
      }
    } catch (error) {
      console.error('[Fractal] Keepalive send failed:', error);
      this._persistPending();
      this._clearBuffer();
    }

    // Flush error buffer via keepalive so errors captured just before unload aren't lost
    if (this.config.captureErrors && this.errorBuffer.length > 0) {
      const errorsEndpoint = this.config.errorsEndpoint || this.endpoint.replace(/\/v1\/batch$/, '/v1/errors');
      const errEnv = this._collectEnvironment();
      const errorsPayload = {
        sent_at: new Date().toISOString(),
        context: {
          player_id: this.playerId,
          session_token: this.sessionId,
          platform: errEnv.platform,
          os_name: errEnv.os_name,
          os_version: errEnv.os_version,
          runtime_version: errEnv.runtime_version,
          app_version: this.config.appVersion || '',
          cpu_model: errEnv.cpu_model,
          cpu_cores: errEnv.cpu_cores,
          gpu_model: errEnv.gpu_model,
          memory_mb: errEnv.memory_mb
        },
        errors: [...this.errorBuffer]
      };
      try {
        fetch(errorsEndpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-API-Key': this.apiKey
          },
          body: JSON.stringify(errorsPayload),
          keepalive: true
        });
        this.errorBuffer = [];
      } catch (_e) {
        // keepalive fetch failed; errors lost at unload — best effort
      }
    }
  }

  _handleVisibilityChange() {
    if (typeof document !== 'undefined' && document.hidden) {
      this._flushBatch();
    }
  }

  // Brings up the three crash layers described in CRASH_PROTOCOL.md.
  _startCrashLayers() {
    this.errorQueue = new ErrorQueue();
    this.sessionMarker = new SessionMarker({
      heartbeatMs: this.config.heartbeatMs || 10000
    });

    // Anything the previous page left behind, read before startNew overwrites
    // the marker.
    const previous = this.sessionMarker.loadPrevious();
    const crashReport = readJSON(KEYS.crashReport);

    this.errorQueue.restore();
    for (const queued of this.errorQueue.snapshot()) {
      this.errorBuffer.push(queued);
    }

    if (crashReport) {
      // A crash report is richer than the marker, so it wins.
      this.errorBuffer.push(crashReport);
      this.errorQueue.add(crashReport);
      removeStored(KEYS.crashReport);
    } else if (previous && previous.clean !== true) {
      const event = buildAbnormalShutdown(previous);
      this.errorBuffer.push(event);
      this.errorQueue.add(event);
    }

    this.sessionMarker.startNew({
      app_version: this.config.appVersion || '',
      environment: this.config.environment || '',
      platform: this._getPlatform()
    });

    this.sessionMarker.startHeartbeat(() => ({
      breadcrumbs: this.breadcrumbs,
      user: this.user || {},
      tags: this.tags || {}
    }));

    if (this.errorBuffer.length > 0) {
      this._flushErrors();
    }
  }

  // Layer 1: write the crash synchronously, because the page may be gone
  // before any network call can complete. The next load replays it.
  _persistCrashReport(error, options = {}) {
    const err = error instanceof Error ? error : new Error(String(error));
    writeJSON(KEYS.crashReport, {
      error_type: 'UnhandledCrash',
      message: err.message,
      stack_trace: err.stack || '',
      severity: 'fatal',
      handled: false,
      breadcrumbs: [...this.breadcrumbs],
      tags: options.tags || {},
      runtime: sdkRuntime(),
      timestamp: new Date().toISOString()
    });
    if (this.sessionMarker) this.sessionMarker.markCrashedVia('notification');
  }

  _setupErrorCapture() {
    // Save and chain existing onerror handler
    this._prevOnError = window.onerror || null;
    window.onerror = (message, source, lineno, colno, error) => {
      this.captureError(error || message, { handled: false, severity: 'error' });
      if (typeof this._prevOnError === 'function') {
        return this._prevOnError(message, source, lineno, colno, error);
      }
      return false;
    };

    window.addEventListener('unhandledrejection', this._handleUnhandledRejection);
  }

  _handleUnhandledRejection(event) {
    const error = event.reason instanceof Error ? event.reason : new Error(String(event.reason));
    this.captureError(error, { handled: false, severity: 'error' });
  }

  _setupBreadcrumbs() {
    const self = this;

    // Wrap console methods, saving originals for restoration on shutdown
    this._origConsoleMethods = {};
    ['log', 'warn', 'error'].forEach((level) => {
      const orig = console[level].bind(console);
      this._origConsoleMethods[level] = orig;
      console[level] = function (...args) {
        self._addBreadcrumb({ category: 'console', message: args.join(' '), level });
        orig(...args);
      };
    });

    // Track clicks
    this._handleClick = (e) => {
      const target = e.target;
      const label = target.textContent?.trim().slice(0, 64) || target.tagName;
      this._addBreadcrumb({ category: 'click', message: label });
    };
    window.addEventListener('click', this._handleClick, { passive: true });

    // Track navigation
    this._handlePopstate = () => {
      this._addBreadcrumb({ category: 'navigation', message: window.location.pathname });
    };
    window.addEventListener('popstate', this._handlePopstate);
  }

  _addBreadcrumb(crumb) {
    this.breadcrumbs.push({
      timestamp: new Date().toISOString(),
      category: crumb.category || 'manual',
      message: crumb.message || '',
      level: crumb.level || 'info'
    });

    if (this.breadcrumbs.length > this.config.maxBreadcrumbs) {
      this.breadcrumbs.shift();
    }
  }

  // Attempts to read the GPU renderer string via WebGL. Returning '' for an unavailable
  // or blocked WebGL context is intentional — it signals "unknown hardware", not an error.
  _detectGPU() {
    if (this._cachedGPU !== undefined) return this._cachedGPU;
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (gl) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        if (ext) {
          this._cachedGPU = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '';
          return this._cachedGPU;
        }
      }
    } catch (_e) {
      // WebGL unavailable or blocked — GPU model is unknown
    }
    this._cachedGPU = '';
    return this._cachedGPU;
  }

  _collectEnvironment() {
    if (typeof navigator === 'undefined') {
      return { platform: 'server', os_name: '', os_version: '', runtime_version: '', cpu_model: '', cpu_cores: 0, gpu_model: '', memory_mb: 0 };
    }

    const ua = navigator.userAgent;
    let osName = '';
    let osVersion = '';

    if (/Windows NT ([\d.]+)/.test(ua)) {
      osName = 'Windows';
      osVersion = ua.match(/Windows NT ([\d.]+)/)?.[1] || '';
    } else if (/Mac OS X ([\d_]+)/.test(ua)) {
      osName = 'macOS';
      osVersion = (ua.match(/Mac OS X ([\d_]+)/)?.[1] || '').replace(/_/g, '.');
    } else if (/Linux/.test(ua)) {
      osName = 'Linux';
    } else if (/Android ([\d.]+)/.test(ua)) {
      osName = 'Android';
      osVersion = ua.match(/Android ([\d.]+)/)?.[1] || '';
    } else if (/iPhone OS ([\d_]+)/.test(ua)) {
      osName = 'iOS';
      osVersion = (ua.match(/iPhone OS ([\d_]+)/)?.[1] || '').replace(/_/g, '.');
    }

    const browserMatch = ua.match(/(Chrome|Firefox|Safari|Edge|Opera)\/([\d.]+)/);
    const runtimeVersion = browserMatch ? `${browserMatch[1]} ${browserMatch[2]}` : ua.slice(0, 64);

    return {
      platform: this._getPlatform(),
      os_name: osName,
      os_version: osVersion,
      runtime_version: runtimeVersion,
      cpu_model: '',
      cpu_cores: navigator.hardwareConcurrency || 0,
      gpu_model: this._detectGPU(),
      memory_mb: navigator.deviceMemory ? Math.round(navigator.deviceMemory * 1024) : 0
    };
  }

  async _flushErrors(retryCount = 0) {
    if (this._errorTrackingGated) {
      return;
    }
    if (this.isFlushingErrors || this.errorBuffer.length === 0) {
      return;
    }

    this.isFlushingErrors = true;

    const errors = [...this.errorBuffer];
    this.errorBuffer = [];

    const env = this._collectEnvironment();
    const errorsEndpoint = this.config.errorsEndpoint || this.endpoint.replace(/\/v1\/batch$/, '/v1/errors');

    const payload = {
      sent_at: new Date().toISOString(),
      context: {
        player_id: this.playerId,
        session_token: this.sessionId,
        platform: env.platform,
        os_name: env.os_name,
        os_version: env.os_version,
        runtime_version: env.runtime_version,
        cpu_model: env.cpu_model,
        cpu_cores: env.cpu_cores,
        gpu_model: env.gpu_model,
        memory_mb: env.memory_mb,
        app_version: this.config.appVersion || '',
        environment: this.config.environment || '',
        sdk_version: SDK_VERSION
      },
      errors
    };

    try {
      const response = await fetch(errorsEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': this.apiKey
        },
        body: JSON.stringify(payload)
      });

      if (response.status === 402) {
        console.error('[Fractal] Error tracking is not included in your plan — errors are NOT being recorded. Upgrade to enable.');
        this._errorTrackingGated = true;
        this.isFlushingErrors = false;
        return;
      }

      if (response.status !== 202) {
        throw new Error(`Server responded with ${response.status}`);
      }

      if (this.debug) {
        console.log(`[Fractal] Flushed ${errors.length} errors`);
      }
    } catch (error) {
      // Use original console.error to avoid breadcrumb on flush failure
      const origError = this._origConsoleMethods?.error || console.error;
      origError('[Fractal] Error flush failed:', error.message);
      if (retryCount < this.config.maxRetries) {
        const delay = this.config.retryDelays[retryCount];
        // Re-add errors to buffer for retry BEFORE resetting the flag
        this.errorBuffer = [...errors, ...this.errorBuffer];
        // Keep isFlushingErrors = true so concurrent captureError calls don't start a new flush
        // The retry setTimeout will reset the flag at top of _flushErrors
        setTimeout(() => {
          this.isFlushingErrors = false;
          this._flushErrors(retryCount + 1);
        }, delay);
        return;
      }
    }

    this.isFlushingErrors = false;
  }
}

// Singleton instance for convenient usage
export const analytics = new FractalAnalytics();

// Default export
export default analytics;
