// Layer 3 of CRASH_PROTOCOL.md: the persistent error queue.
//
// Errors are written to storage BEFORE the POST and cleared only on a 2xx, so
// a tab that dies mid-submission loses nothing — the next load retries.
//
// Cap is 100 entries, FIFO drop on overflow, per the spec.

import { KEYS, readJSON, writeJSON, remove } from './storage.js';

export const MAX_ERRORS = 100;

export class ErrorQueue {
  constructor(max = MAX_ERRORS) {
    this.max = max;
    this.items = [];
  }

  // Loads anything a previous page left behind. The file is not cleared here:
  // it is cleared only once a POST succeeds.
  restore() {
    const stored = readJSON(KEYS.errorsQueue);
    if (Array.isArray(stored)) {
      this.items = stored.slice(-this.max);
    }
    return this.items.length;
  }

  add(event) {
    this.items.push(event);
    if (this.items.length > this.max) {
      this.items = this.items.slice(-this.max);
    }
    this.persist();
  }

  addAll(events) {
    for (const e of events) this.items.push(e);
    if (this.items.length > this.max) {
      this.items = this.items.slice(-this.max);
    }
    this.persist();
  }

  size() {
    return this.items.length;
  }

  isEmpty() {
    return this.items.length === 0;
  }

  snapshot() {
    return this.items.slice();
  }

  // Drops the first `count` entries — the ones a successful POST just sent.
  clearSent(count) {
    this.items = this.items.slice(count);
    if (this.items.length === 0) {
      remove(KEYS.errorsQueue);
    } else {
      this.persist();
    }
  }

  clear() {
    this.items = [];
    remove(KEYS.errorsQueue);
  }

  persist() {
    return writeJSON(KEYS.errorsQueue, this.items);
  }
}
