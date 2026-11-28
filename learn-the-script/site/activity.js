"use strict";

// First-party, best-effort activity recording. Learning never waits for telemetry.
class LearningActivity {
  constructor(getCsrfToken) {
    this.getCsrfToken = getCsrfToken;
    this.events = [];
    this.intervals = [];
    this.pending = null;
    this.inFlight = null;
    this.ready = false;
    this.paused = false;
    this.generation = 0;
    this.clockOffset = 0;
    this.lastInput = performance.now();
    this.lastSample = performance.now();
    this.onInput = () => { this.sample(); this.lastInput = performance.now(); };
    for (const name of ["pointerdown", "keydown", "scroll", "touchstart"]) {
      document.addEventListener(name, this.onInput, { capture: true, passive: true });
    }
    document.addEventListener("visibilitychange", () => {
      this.sample();
      if (document.hidden) void this.flush();
      else this.resumeVisit();
    });
    window.addEventListener("focus", () => this.resumeVisit());
    window.addEventListener("blur", () => { this.sample(); void this.flush(); });
    window.addEventListener("pagehide", () => { this.sample(); void this.flush(); });
    window.addEventListener("pageshow", () => { this.lastSample = performance.now(); });
    setInterval(() => this.sample(), 1000);
    setInterval(() => { void this.flush(); }, 30_000);
    void this.initialize();
  }

  async initialize() {
    if (this.initializing) return this.initializing;
    const generation = this.generation;
    const initialize = async () => {
      const before = Date.now();
      const response = await fetch("/api/activity", { cache: "no-store", signal: AbortSignal.timeout(8000) });
      if (!response.ok) return;
      const payload = await response.json();
      if (generation !== this.generation || !Number.isFinite(payload.server_time_ms)) return;
      this.clockOffset = payload.server_time_ms - (before + Date.now()) / 2;
      this.ready = true;
    };
    // Serialize the initial anonymous-cookie handshake across tabs.
    this.initializing = (navigator.locks
      ? navigator.locks.request("learning-activity-bootstrap", initialize)
      : initialize()).catch(() => {}).finally(() => { this.initializing = null; });
    return this.initializing;
  }

  resumeVisit() {
    if (document.hidden || !document.hasFocus() || this.paused) return;
    const now = performance.now();
    if (this.lastReturn != null && now - this.lastReturn < 500) return;
    this.lastReturn = now;
    this.lastSample = now;
    this.lastInput = now;
    const view = document.body?.dataset.view;
    if (["script", "text", "read"].includes(view)) this.track("page_view", { view });
  }

  sample() {
    const now = performance.now();
    const elapsed = now - this.lastSample;
    const remainingBeforeIdle = 120_000 - (this.lastSample - this.lastInput);
    this.lastSample = now;
    if (this.paused || document.hidden || !document.hasFocus() || elapsed <= 0 || elapsed > 5000) return;
    const active = Math.min(elapsed, Math.max(0, remainingBeforeIdle));
    if (!active) return;
    const end = Date.now() - (elapsed - active);
    const start = end - active;
    const previous = this.intervals.at(-1);
    if (previous && start - previous[1] <= 20 && end - previous[0] <= 60_000) previous[1] = end;
    else this.intervals.push([start, end]);
    this.intervals = this.intervals.filter(interval => interval[1] >= Date.now() - 120_000).slice(-20);
  }

  track(name, details = {}) {
    if (this.paused) return;
    this.events.push({ name, at: Date.now(), details });
    this.events = this.events.slice(-200);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, 2000);
  }

  async flush() {
    if (this.paused) return;
    if (this.inFlight) return this.inFlight;
    const generation = this.generation;
    const send = async () => {
      if (!this.ready) await this.initialize();
      if (!this.ready || this.paused || generation !== this.generation) return;
      this.sample();
      if (!this.pending) {
        const cutoff = Date.now() - 120_000;
        this.events = this.events.filter(event => event.at >= cutoff);
        this.intervals = this.intervals.filter(interval => interval[1] > cutoff)
          .map(([start, end]) => [Math.max(start, cutoff), end]);
        if (!this.events.length && !this.intervals.length) return;
        this.pending = {
          batch_id: crypto.randomUUID(),
          events: this.events.splice(0, 50).map(event => ({ ...event, at: event.at + this.clockOffset })),
          intervals: this.intervals.splice(0, 20).map(interval => interval.map(at => at + this.clockOffset)),
        };
      }
      const headers = { "Content-Type": "application/json" };
      const csrf = this.getCsrfToken();
      if (csrf) headers["X-CSRF-Token"] = csrf;
      const response = await fetch("/api/activity", {
        method: "POST", headers, body: JSON.stringify(this.pending), keepalive: true,
        signal: AbortSignal.timeout(8000),
      });
      if (generation !== this.generation) return;
      if (response.ok) {
        const result = await response.json();
        if (generation !== this.generation) return;
        this.pending = null;
        if (result.closed) this.paused = true;
        if (result.session_id && Number.isFinite(result.active_seconds)) {
          window.dispatchEvent(new CustomEvent("learning-session-activity", { detail: result }));
        }
      }
      if (response.status === 400) this.pending = null;
      if (response.status === 409) this.ready = false;
      if (response.status === 401 || response.status === 403) {
        // Another tab changed identity; never attribute its old queue to a new user.
        this.paused = true;
        this.pending = null;
        this.events = [];
        this.intervals = [];
      }
    };
    this.inFlight = send().catch(() => {}).finally(() => {
      if (generation === this.generation) this.inFlight = null;
    });
    return this.inFlight;
  }

  resetIdentity() {
    this.generation += 1;
    this.events = [];
    this.intervals = [];
    this.pending = null;
    this.inFlight = null;
    this.ready = false;
    this.paused = false;
    this.lastInput = performance.now();
    this.lastSample = performance.now();
    void this.initialize();
  }
}
