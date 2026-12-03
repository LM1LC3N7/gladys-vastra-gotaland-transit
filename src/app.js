// -----------------------------------------------------------------------------
// The integration: gets an access token (OAuth 2 client credentials), reads
// the next departures at each watched stop area (Planera Resa v4) and the
// traffic situations in effect there (Traffic Situations v1), publishes what
// each stop sees, fires the "new traffic situation" scene trigger, and tells
// in the status exactly where each stands.
//
// Pace and courtesy toward Västtrafik (its terms ask to keep the use to what
// the purpose needs; no numeric quota is published):
//   - one request at a time, 1 s at least between the starts of two;
//   - per round: one departures request per stop; the situations every 5
//     minutes, one request per stop;
//   - one token for everything, kept in memory only, used until it expires
//     (24 h); two token requests are 60 s apart at least; a 401 on a token
//     that was accepted before gets one new token and one retry; a 401 on a
//     new token is a missing subscription, never a renewal loop;
//   - the period is measured from the start of a round, never shorter than
//     the interval: neither a restart (the time of the last attempt is in
//     /data, written before the round), nor a reconnection, a saved but
//     unchanged configuration, Discovery or the button reads sooner;
//   - a 429, a 5xx or an unexpected status pauses that service (bounded,
//     doubled, kept in /data); refused credentials (token server: 401 or
//     `invalid_client`) are never sent again until they change or the
//     button's retry succeeds (two salted 8-bit prints in /data, never the
//     credentials).
//
// Never a value without proof: a departure is counted against the `Date` of
// the answer that carries it; a failed or unreadable read publishes nothing
// (never 0), and the status says since when.
//
// Clocks: the decisions (gap, pause, period, token life) use the monotonic
// clock, read once per decision; the wall clock serves /data (restart), the
// situations in effect and the times shown.
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import {
  CLOCK_SKEW,
  CONFIG_RETRY_FIRST,
  CONFIG_RETRY_MAX,
  DENIED_FIRST,
  DENIED_MAX,
  FEATURES,
  FRESH_SITUATION,
  MINUTE,
  MISSING_RETRY,
  PAUSE_429_FIRST,
  PAUSE_5XX_FIRST,
  PAUSE_MAX,
  PAUSE_MIN,
  REFRESH_MIN,
  REQUEST_GAP,
  SCENE_EVENTS_PER_READ,
  SCENE_TEXT_MAX,
  SCENE_TRIGGER,
  SECOND,
  SEEN_KEEP,
  SEEN_MAX,
  SITUATIONS_INTERVAL,
  SITUATIONS_RETRY_MAX,
  SITUATIONS_SLACK,
  TOKEN_EARLY,
  TOKEN_GAP,
} from './constants.js';
import { normalizeConfig, stopKey } from './config.js';
import {
  TOKEN_BODY,
  TOKEN_URL,
  basicAuth,
  departuresUrl,
  readDepartures,
  readSituations,
  readToken,
  request,
  situationsUrl,
} from './vt.js';
import { buildDevices, isStopDevice, stopIds } from './devices.js';
import { M, configErrors, failure, formatTime, stopLabel } from './i18n.js';
import { createFileStore } from './store.js';
import {
  countWithin,
  departureText,
  inEffect,
  situationText,
  sortSituations,
  stopDepartures,
  summary,
} from './watch.js';

const SAVE_BOUND = 2 * SECOND;
/** An unreadable /data is read again this often. */
const RELOAD_DELAY = 10 * SECOND;
const GLADYS_BOUND = 10 * SECOND;
const STATUS_MAX = 1500;
const LANGS = ['en', 'fr'];
const SERVICES = ['token', 'departures', 'situations'];
/** A persisted pause longer than this is not believed. */
const PAUSE_BELIEVED = 2 * PAUSE_MAX;
const PAUSE_KINDS = ['rate', 'server', 'http', 'denied'];
const STOP_KEY = /^stop[1-4]$/;
const PRINT = /^[0-9a-f]{2}$/;

const isTime = (value) => Number.isFinite(value) && value > 0;

export class VasttrafikApp {
  constructor({
    gladys,
    logger = console,
    now = () => Date.now(),
    monotonic = () => performance.now(),
    timers = globalThis,
    store = createFileStore(),
    fetchImpl = (...args) => fetch(...args),
    urls = {},
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.store = store;
    this.fetchImpl = fetchImpl;
    this.urls = urls;

    /** Bumped by every start and stop: an older round goes quiet. */
    this.gen = 0;
    /** Bumped by every connection and disconnection (config retry loop). */
    this.connGen = 0;
    this.config = null;
    this.interval = null;
    this.cycleTimer = null;
    this.reloadTimer = null;
    this.sleeps = new Set();
    this.pendingStart = undefined;
    this.starting = null;

    this.lastRequestMono = -Infinity;
    this.inflight = null;
    /** Per service: the monotonic end of its pause, or null. */
    this.pauseUntilMono = { token: null, departures: null, situations: null };
    /**
     * The access token, in memory only: `{ value, creds, expiresMono (null:
     * unknown, used until a 401), accepted (the services that answered it) }`.
     */
    this.token = null;
    /** The monotonic time of the last token request (60 s apart at least). */
    this.lastTokenMono = null;
    /** Whether the token server is being asked by the button (a refusal may go once). */
    this.probing = false;
    /** The last token failure (status), until a token comes. */
    this.tokenFailure = null;
    this.nextDueMono = null;
    this.lastStatus = null;
    this.lastFingerprints = null;
    /** The credentials of the previous configuration (memory only). */
    this.lastCreds = undefined;
    this.publishedNames = null;
    /** Whether a round (or the button's retry) runs. */
    this.inRound = false;

    /** Per stop: `{ fingerprint, name }`, what Västtrafik told of it. */
    this.learnt = new Map();
    /** Per stop: `{ fingerprint, mono, kind, status }`, a stop asked again later. */
    this.missing = new Map();
    /** Per stop: `{ dueMono, level }` of the next situations read. */
    this.situationsDue = new Map();
    /** Per stop: `{ fingerprint, dep, situations }`, what the status tells. */
    this.results = new Map();

    this.loaded = false;
    this.storeStatus = 'absent';
    this.persisted = this.emptyState();

    /** The start of the process, and the last round started in it. */
    this.startMono = this.monotonic();
    this.lastAttemptMono = null;
    /** Whether /data tells the last attempt (null: not known yet). */
    this.dataTells = null;
    /** A save to /data failed (the status says so); a slow one is only late. */
    this.saveFailed = false;
    /** Whether the last `persist()` failed, not only came late. */
    this.lastSaveFailed = false;
  }

  emptyState() {
    return {
      salt: randomBytes(16).toString('hex'),
      refused: null,
      pause: {},
      confirmed: {},
      stops: {},
    };
  }

  // --- Lifecycle -------------------------------------------------------------

  /**
   * A connection to Gladys: read the configuration, then start. A failing
   * `getConfig()` is retried forever, spaced out (5 s doubled up to 5 min),
   * with the status saying so.
   */
  async connected() {
    const conn = ++this.connGen;
    // A new connection: Gladys gets the status again, even unchanged.
    this.lastStatus = null;
    let delay = CONFIG_RETRY_FIRST;
    for (;;) {
      let raw;
      try {
        raw = await this.bounded(() => this.gladys.getConfig());
      } catch (err) {
        if (conn !== this.connGen) return;
        this.logger.warn(
          `Configuration not read (${err?.name ?? 'Error'}); retry in ${delay / SECOND} s`,
        );
        await this.setStatus(
          false,
          M.configRetry({ seconds: Math.round(delay / SECOND) }),
          this.gen,
        );
        await this.sleep(delay);
        if (conn !== this.connGen) return;
        delay = Math.min(delay * 2, CONFIG_RETRY_MAX);
        continue;
      }
      if (conn !== this.connGen) return;
      await this.start(raw);
      return;
    }
  }

  async disconnected() {
    this.connGen += 1;
    await this.stop();
  }

  /**
   * Apply a configuration. Configurations saved in a row apply one after the
   * other, the last one winning.
   */
  start(raw) {
    this.pendingStart = { raw };
    if (!this.starting) {
      this.starting = (async () => {
        try {
          while (this.pendingStart) {
            const { raw: next } = this.pendingStart;
            this.pendingStart = undefined;
            await this.applyConfig(next);
          }
        } finally {
          this.starting = null;
        }
      })();
    }
    return this.starting;
  }

  async stop() {
    this.gen += 1;
    this.cancelTimers();
    await this.persist();
  }

  /** Waits for the start in progress and the request in flight (tests). */
  async idle() {
    while (this.starting || this.inflight) {
      await this.starting;
      await this.inflight;
    }
  }

  cancelTimers() {
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = null;
    if (this.reloadTimer) this.timers.clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
    for (const sleep of this.sleeps) {
      this.timers.clearTimeout(sleep.timer);
      sleep.resolve();
    }
    this.sleeps.clear();
  }

  /** A wait on the injected timers, released at once by a stop. */
  sleep(ms) {
    return new Promise((resolve) => {
      const entry = { resolve };
      entry.timer = this.timers.setTimeout(
        () => {
          this.sleeps.delete(entry);
          resolve();
        },
        Math.max(0, ms),
      );
      this.sleeps.add(entry);
    });
  }

  /** The identity of a pair of credentials, in memory only. */
  static credsKey(credentials) {
    return credentials ? `${credentials.id}\u0000${credentials.secret}` : null;
  }

  async applyConfig(raw) {
    this.gen += 1;
    const gen = this.gen;
    this.cancelTimers();
    const config = normalizeConfig(raw);
    this.config = config;
    this.interval = config.refreshSeconds * SECOND;
    this.load();
    this.scheduleReload(gen);
    for (const error of config.errors) {
      this.logger.warn(`Configuration: field ${error.field} refused (${error.code})`);
    }
    // Credentials changed since the previous configuration: a refusal of the
    // old ones never holds the new ones (even when their prints coincide),
    // and the token of the old ones is dropped.
    const creds = VasttrafikApp.credsKey(config.credentials);
    if (this.lastCreds !== undefined && this.lastCreds !== creds) {
      this.persisted.refused = null;
      this.pauseUntilMono.token = null;
      delete this.persisted.pause.token;
      this.tokenFailure = null;
      this.lastTokenMono = null;
    }
    if (this.token && this.token.creds !== creds) this.token = null;
    this.lastCreds = creds;
    await this.publishDevices();
    if (gen !== this.gen) return;
    if (config.stops.length === 0) {
      const errors = configErrors(config.errors);
      await this.setStatus(
        false,
        { en: `${M.noStop.en} ${errors.en}`.trim(), fr: `${M.noStop.fr} ${errors.fr}`.trim() },
        gen,
      );
      return;
    }
    // Forget what the changed stops saw; keep what the others saw.
    const fingerprints = new Map(
      config.stops.map((stop) => [stopKey(stop), this.fingerprint(stop)]),
    );
    for (const map of [this.results, this.learnt, this.missing]) {
      for (const [key, entry] of [...map]) {
        if (entry.fingerprint !== fingerprints.get(key)) map.delete(key);
      }
    }
    if (this.dataTells === null) await this.checkData();
    if (gen !== this.gen) return;
    const changed =
      this.lastFingerprints !== null &&
      JSON.stringify([...fingerprints]) !== JSON.stringify([...this.lastFingerprints]);
    this.lastFingerprints = fingerprints;
    if (changed) this.situationsDue.clear();

    // When is the first round due? One clock read for the decision.
    const wall = this.now();
    const mono = this.monotonic();
    let wait = 0;
    const last = this.persisted.lastAttemptAt;
    if (!changed) {
      if (this.lastAttemptMono !== null) {
        // A round already ran in this process: its monotonic time decides.
        wait = Math.max(0, this.lastAttemptMono + this.interval - mono);
      } else if (!this.dataTells) {
        // /data cannot tell the last attempt: a restart never reads at once.
        wait = Math.max(0, this.startMono + REFRESH_MIN * SECOND - mono);
      } else if (isTime(last)) {
        wait = Math.max(0, last + this.interval - wall);
      }
    }
    for (const service of SERVICES) {
      const pause = this.persisted.pause[service];
      if (!pause || !isTime(pause.until) || pause.until <= wall) continue;
      if (pause.until - wall > PAUSE_BELIEVED) continue;
      const until = mono + (pause.until - wall);
      if (this.pauseUntilMono[service] === null || this.pauseUntilMono[service] < until) {
        this.pauseUntilMono[service] = until;
      }
    }
    this.nextDueMono = mono + wait;
    await this.updateStatus(gen);
    if (gen !== this.gen) return;
    this.scheduleCycle(Math.min(wait, this.interval), gen);
  }

  /**
   * Whether /data tells when Västtrafik was last read: readable, with no date
   * in the future, and writable (checked by writing it back before any read).
   */
  async checkData() {
    const last = this.persisted.lastAttemptAt;
    if (this.storeStatus === 'unreadable') this.dataTells = false;
    else if (isTime(last) && last > this.now()) {
      this.logger.warn('The last attempt in /data is in the future: not believed');
      this.dataTells = false;
    } else {
      // Readable is not enough: a /data that cannot be written would keep an
      // old attempt time and let every restart read. A slow save does not
      // tell either (the safe side), but only a failure is said as one.
      this.dataTells = await this.persist();
      if (this.lastSaveFailed) this.saveFailed = true;
    }
  }

  scheduleCycle(delay, gen) {
    if (gen !== this.gen) return;
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = this.timers.setTimeout(
      () => {
        this.cycleTimer = null;
        this.runCycle(gen).catch((err) => {
          this.logger.error(`Read failed (${err?.name ?? 'Error'})`);
          // Never left without a next round: armed again at the interval.
          if (gen === this.gen && this.config) {
            this.nextDueMono = this.monotonic() + this.interval;
            this.scheduleCycle(this.interval, gen);
          }
        });
      },
      Math.max(0, delay),
    );
  }

  load() {
    if (this.loaded) return;
    this.loaded = true;
    const { status, persisted } = this.readStore();
    this.storeStatus = status;
    if (status === 'unreadable') {
      this.logger.warn(
        'The state file of /data is unreadable: left untouched, running from memory',
      );
    }
    this.persisted = persisted;
  }

  /** One read of /data, checked field by field: `{ status, persisted }`. */
  readStore() {
    let result;
    try {
      result = this.store.load();
    } catch {
      result = { status: 'unreadable', data: {} };
    }
    const data = result.status === 'unreadable' ? {} : (result.data ?? {});
    const persisted = this.emptyState();
    const object = (value) =>
      value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    if (typeof data.salt === 'string' && /^[0-9a-f]{32}$/.test(data.salt))
      persisted.salt = data.salt;
    if (isTime(data.lastAttemptAt)) persisted.lastAttemptAt = data.lastAttemptAt;
    const r = object(data.refused);
    if (typeof r.a === 'string' && PRINT.test(r.a) && typeof r.b === 'string' && PRINT.test(r.b)) {
      persisted.refused = { a: r.a, b: r.b };
    }
    for (const service of SERVICES) {
      const p = object(data.pause)[service];
      if (!p || typeof p !== 'object') continue;
      const level = (n) => (Number.isInteger(n) && n >= 0 && n <= 30 ? n : 0);
      persisted.pause[service] = {
        until: isTime(p.until) ? p.until : null,
        kind: PAUSE_KINDS.includes(p.kind) ? p.kind : 'rate',
        status: Number.isInteger(p.status) && p.status >= 100 && p.status <= 599 ? p.status : null,
        level429: level(p.level429),
        level5xx: level(p.level5xx),
        levelDenied: level(p.levelDenied),
      };
    }
    for (const [key, print] of Object.entries(object(data.confirmed))) {
      if (STOP_KEY.test(key) && typeof print === 'string' && /^[0-9a-f]{32}$/.test(print)) {
        persisted.confirmed[key] = print;
      }
    }
    for (const [key, stop] of Object.entries(object(data.stops))) {
      if (!STOP_KEY.test(key) || !stop || typeof stop.fingerprint !== 'string') continue;
      const seen = {};
      for (const [id, at] of Object.entries(object(stop.seen)).slice(0, SEEN_MAX)) {
        if (/^[A-Za-z0-9-]{1,40}$/.test(id) && isTime(at)) seen[id] = at;
      }
      persisted.stops[key] = { fingerprint: stop.fingerprint, seen };
    }
    return { status: result.status, persisted };
  }

  /**
   * An unreadable /data is read again every 10 s, one read at a time, on its
   * own timer (never on the path of a read or of the button). Once readable,
   * its state and the memory's are merged on the safe side.
   */
  scheduleReload(gen) {
    if (this.storeStatus !== 'unreadable' || this.reloadTimer || gen !== this.gen) return;
    this.reloadTimer = this.timers.setTimeout(() => {
      this.reloadTimer = null;
      if (gen !== this.gen) return;
      const { status, persisted } = this.readStore();
      if (status === 'unreadable') {
        this.scheduleReload(gen);
        return;
      }
      this.adopt(persisted);
      this.storeStatus = status;
      this.logger.info('The state file of /data is readable again: merged');
      this.persist().catch(() => {});
    }, RELOAD_DELAY);
  }

  /**
   * Takes the state read from /data (and its salt), keeping what memory
   * learnt meanwhile: the later pause, a refusal seen in memory, a refusal of
   * the file lifted by a token received in memory for the same credentials.
   */
  adopt(file) {
    const mem = this.persisted;
    const config = this.config;
    const memFingerprints = new Map(
      (config?.stops ?? []).map((s) => [stopKey(s), this.fingerprint(s)]),
    );
    const refusedInMemory = this.isRefused();
    this.persisted = file;
    const creds = config?.credentials ?? null;
    if (creds && refusedInMemory) {
      file.refused = this.credentialPrints(creds);
    } else if (creds && this.token && this.token.creds === VasttrafikApp.credsKey(creds)) {
      // Västtrafik gave a token for these credentials in this process: the refusal is old.
      file.refused = null;
    }
    for (const service of SERVICES) {
      const m = mem.pause[service];
      const f = file.pause[service];
      if (m && isTime(m.until) && (!f || !isTime(f.until) || f.until < m.until))
        file.pause[service] = m;
    }
    if (isTime(mem.lastAttemptAt) && !(file.lastAttemptAt >= mem.lastAttemptAt)) {
      file.lastAttemptAt = mem.lastAttemptAt;
    }
    // The maps of memory follow the salt of the file.
    for (const stop of config?.stops ?? []) {
      const key = stopKey(stop);
      const next = this.fingerprint(stop);
      for (const map of [this.results, this.learnt, this.missing]) {
        const entry = map.get(key);
        if (entry && entry.fingerprint === memFingerprints.get(key)) entry.fingerprint = next;
      }
      if (mem.confirmed[key] === memFingerprints.get(key)) file.confirmed[key] = next;
      this.lastFingerprints?.set(key, next);
    }
  }

  /** A salted fingerprint of a stop: never its gid in clear in /data. */
  fingerprint(stop) {
    return createHash('sha256')
      .update(JSON.stringify([this.persisted.salt, 'stop', stop.gid]))
      .digest('hex')
      .slice(0, 32);
  }

  /**
   * Two salted 8-bit prints of refused credentials, with different labels:
   * enough to tell "other credentials" after a restart (1 pair in 65,536
   * shares both), far too short to find them back.
   */
  credentialPrints(credentials) {
    const print = (label) =>
      createHash('sha256')
        .update(
          `${this.persisted.salt}\u0000${label}\u0000${credentials.id}\u0000${credentials.secret}`,
        )
        .digest('hex')
        .slice(0, 2);
    return { a: print('a'), b: print('b') };
  }

  isRefused() {
    const refused = this.persisted.refused;
    const creds = this.config?.credentials;
    if (!refused || !creds) return false;
    const prints = this.credentialPrints(creds);
    return refused.a === prints.a && refused.b === prints.b;
  }

  /**
   * A call to Gladys, never waited for more than 10 s: a Gladys that does
   * not answer never holds a round. Rejects when late, as a failed call.
   */
  async bounded(fn) {
    let timer;
    const late = new Promise((_, reject) => {
      timer = this.timers.setTimeout(
        () => reject(new Error('Gladys did not answer')),
        GLADYS_BOUND,
      );
    });
    try {
      return await Promise.race([Promise.resolve().then(fn), late]);
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  /**
   * Saves /data without ever waiting more than SAVE_BOUND for it: true once
   * written. `lastSaveFailed` tells a failure from a save that is only late
   * (or not attempted: /data unreadable, left untouched); a late save that
   * fails afterwards is a failure, said when it does.
   */
  async persist() {
    this.lastSaveFailed = false;
    if (!this.loaded || this.storeStatus === 'unreadable') return false;
    let timer;
    const bound = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve('late'), SAVE_BOUND);
    });
    const failed = (err) =>
      this.logger.warn(`Saving /data failed (${err?.code ?? err?.name ?? 'Error'})`);
    try {
      const saving = Promise.resolve(this.store.save(this.persisted));
      const outcome = await Promise.race([saving.then(() => 'saved'), bound]);
      if (outcome === 'saved') return true;
      this.logger.warn('Saving /data is slow: going on without waiting');
      saving.catch((err) => {
        failed(err);
        this.saveFailed = true;
        // Said once it fails, not at the next round only.
        this.updateStatus(this.gen).catch(() => {});
      });
      return false;
    } catch (err) {
      failed(err);
      this.lastSaveFailed = true;
      return false;
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  // --- Discovery, button -----------------------------------------------------

  /** The Västtrafik names of the stops learnt so far. */
  names() {
    const names = new Map();
    for (const [key, info] of this.learnt) if (info.name) names.set(key, info.name);
    return names;
  }

  async publishDevices() {
    const config = this.config ?? normalizeConfig(this.gladys.config);
    try {
      const names = this.names();
      this.publishedNames = JSON.stringify([...names]);
      await this.bounded(() =>
        this.gladys.publishDiscoveredDevices(buildDevices(this.gladys, config, names)),
      );
    } catch (err) {
      this.logger.warn(`Discovery not published (${err?.name ?? 'Error'})`);
    }
  }

  /** Discovery: the stops of the configuration, never a read. */
  scan() {
    return this.publishDevices();
  }

  /**
   * The button: what the last read of each stop gave. When Västtrafik refused
   * the credentials, it asks one token with them (30 s at least after the
   * previous token request): a token lifts the refusal. It never reads
   * otherwise.
   */
  async testConnection() {
    const config = this.config;
    if (!config) return M.starting;
    if (!config.credentials || !this.isRefused() || config.stops.length === 0) {
      return this.composeStatus().message;
    }
    if (this.inRound) return M.busy;
    const gen = this.gen;
    this.inRound = true;
    try {
      const last = this.lastTokenMono;
      if (last === null || this.monotonic() - last >= REFRESH_MIN * SECOND) {
        this.probing = true;
        try {
          await this.ensureToken(gen, { spacing: REFRESH_MIN * SECOND });
        } finally {
          this.probing = false;
        }
      }
    } finally {
      this.inRound = false;
    }
    await this.persist();
    await this.updateStatus(gen);
    return this.composeStatus().message;
  }

  // --- The read round --------------------------------------------------------

  async runCycle(gen) {
    if (gen !== this.gen) return;
    const mono0 = this.monotonic();
    const left = (this.nextDueMono ?? mono0) - mono0;
    if (left > 0) {
      this.scheduleCycle(Math.min(left + 5, this.interval), gen);
      await this.updateStatus(gen);
      return;
    }
    // A round (or the button) still running: this one comes right after it.
    if (this.inRound) {
      this.scheduleCycle(SECOND, gen);
      return;
    }
    this.inRound = true;
    try {
      await this.round(gen);
    } finally {
      this.inRound = false;
    }
  }

  /** One round: the departures of each stop, the situations when due. */
  async round(gen) {
    const start = this.monotonic();
    this.lastAttemptMono = start;
    this.nextDueMono = start + this.interval;
    // The time of the attempt is in /data before the first request.
    this.persisted.lastAttemptAt = this.now();
    // The next round is armed first: neither a slow /data nor a Gladys that
    // does not answer a publication holds it back.
    this.scheduleCycle(this.interval, gen);
    // Only a failure is said: neither a slow save (late, not lost) nor an
    // unreadable /data (left untouched, said on its own).
    await this.persist();
    this.saveFailed = this.lastSaveFailed;
    if (gen !== this.gen) return;
    await this.readAllDepartures(gen);
    if (gen !== this.gen) return;
    await this.readAllSituations(gen, start);
    if (gen !== this.gen) return;
    await this.persist();
    if (this.lastSaveFailed) this.saveFailed = true;
    if (gen !== this.gen) return;
    if (this.publishedNames !== JSON.stringify([...this.names()])) {
      await this.publishDevices();
      if (gen !== this.gen) return;
    }
    await this.updateStatus(gen);
  }

  /** The pause left for a service, in ms (0 when none). */
  pausedFor(service, mono = this.monotonic()) {
    const until = this.pauseUntilMono[service];
    return until === null ? 0 : Math.max(0, until - mono);
  }

  /**
   * One request, when its turn comes: after the one in flight, 1 s after the
   * start of the previous one. `null` when stopped meanwhile. A 429, a 5xx
   * or another unexpected status pauses the service, even when the configuration changed while the
   * request was out.
   */
  async call(url, gen, service, init = {}) {
    for (;;) {
      if (gen !== this.gen) return null;
      if (this.inflight) {
        await this.inflight;
        continue;
      }
      const wait = this.lastRequestMono + REQUEST_GAP - this.monotonic();
      if (wait > 0) {
        await this.sleep(wait);
        continue;
      }
      break;
    }
    // A pause started meanwhile (a late answer of an older round) holds this one.
    if (this.pausedFor(service) > 0) return { ok: false, kind: 'paused' };
    this.lastRequestMono = this.monotonic();
    const job = request(url, { ...init, fetchImpl: this.fetchImpl, timers: this.timers });
    this.inflight = job.then(
      () => {},
      () => {},
    );
    let result;
    try {
      result = await job;
    } finally {
      this.inflight = null;
    }
    if (!result.ok && ['rate', 'server', 'http'].includes(result.kind)) {
      this.startPause(service, result);
      if (gen !== this.gen) await this.persist();
    }
    return result;
  }

  /**
   * A usable token: `{ ok: true, token }` or `{ ok: false, kind, status? }`.
   * Kept until it expires (less than 30 s left); a new one is asked 60 s at
   * least after the previous request (`spacing`), never while the token
   * server is paused, never with refused credentials (the button excepted).
   */
  async ensureToken(gen, { spacing = TOKEN_GAP } = {}) {
    const creds = this.config.credentials;
    if (!creds) return { ok: false, kind: 'no_credentials' };
    if (this.isRefused() && !this.probing) return { ok: false, kind: 'refused' };
    const key = VasttrafikApp.credsKey(creds);
    const mono = this.monotonic();
    const token = this.token;
    if (
      token &&
      token.creds === key &&
      (token.expiresMono === null || mono < token.expiresMono - TOKEN_EARLY)
    ) {
      return { ok: true, token };
    }
    if (this.pausedFor('token', mono) > 0) return { ok: false, kind: 'paused' };
    if (this.lastTokenMono !== null && mono - this.lastTokenMono < spacing) {
      return this.tokenFailure ?? { ok: false, kind: 'token' };
    }
    this.lastTokenMono = mono;
    const answer = await this.call(this.urls.token ?? TOKEN_URL, gen, 'token', {
      method: 'POST',
      headers: {
        Authorization: basicAuth(creds),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: TOKEN_BODY,
    });
    if (answer === null) return { ok: false, kind: 'paused' };
    const read = readToken(answer);
    if (!read.ok) {
      if (read.kind === 'paused') return read;
      this.token = null;
      if (read.kind === 'refused') {
        // Only these credentials: a token of other ones never got here.
        if (VasttrafikApp.credsKey(this.config.credentials) === key) {
          this.persisted.refused = this.credentialPrints(creds);
        }
        this.logger.warn('Västtrafik refused the key and secret: not sent again until they change');
      } else if (read.kind === 'http' && answer.kind !== 'http') {
        // A 400 that is no OAuth refusal, a 403, a 404: paused (an `http` kind already is).
        this.startPause('token', { kind: 'http', status: read.status });
      }
      this.logger.warn(`No access token (${read.kind})`);
      this.tokenFailure = { ok: false, kind: read.kind, status: read.status };
      return this.tokenFailure;
    }
    // A token came: the credentials are good, their refusal and pause end.
    this.tokenFailure = null;
    this.pauseUntilMono.token = null;
    delete this.persisted.pause.token;
    if (this.persisted.refused) {
      this.persisted.refused = null;
      this.logger.info('The key and secret were accepted again');
      // What the stops said of the refusal is old: read at the next round.
      for (const entry of this.results.values()) {
        for (const part of ['dep', 'situations']) {
          if (entry[part]?.failure?.kind === 'refused') entry[part].failure.kind = 'accepted';
        }
      }
    }
    // The life counts from the request (the safe side), on the monotonic clock.
    this.token = {
      value: read.token,
      creds: key,
      expiresMono: read.life === null ? null : mono + read.life,
      // The services whose API answered this token (a 401 there later means it expired).
      accepted: new Set(),
    };
    return { ok: true, token: this.token };
  }

  /**
   * A request to Planera Resa or Traffic Situations with the token. A 401 on
   * a token that the same API already answered drops it: one new token and
   * one retry. A 401 or 403 on a new token is not a renewal: the
   * service is paused (`denied`: a missing subscription), never the
   * credentials refused.
   */
  async apiCall(service, url, gen, headers = {}) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const got = await this.ensureToken(gen);
      if (gen !== this.gen) return null;
      if (!got.ok) return got;
      const token = got.token;
      const answer = await this.call(url, gen, service, {
        headers: { Authorization: `Bearer ${token.value}`, ...headers },
      });
      if (answer === null || gen !== this.gen) return null;
      if (answer.ok || answer.kind === 'not_found' || answer.kind === 'bad_request') {
        token.accepted.add(service);
        this.endDenied(service);
        return answer;
      }
      if (answer.kind !== 'denied') return answer;
      if (
        answer.status === 401 &&
        token.accepted.has(service) &&
        attempt === 0 &&
        this.token === token
      ) {
        this.logger.warn(`${service}: the token was not accepted any more: a new one is asked`);
        this.token = null;
        continue;
      }
      this.startPause(service, { kind: 'denied', status: answer.status });
      return answer;
    }
    return { ok: false, kind: 'token' };
  }

  endDenied(service) {
    this.pauseUntilMono[service] = null;
    delete this.persisted.pause[service];
  }

  /** Whether the `Date` of an answer is believable: `{ at }` or `{ kind }`. */
  freshness(answer) {
    const at = answer.serverDate;
    if (at === null || at === undefined) return { kind: 'no_date' };
    const skew = at - this.now();
    if (Math.abs(skew) > CLOCK_SKEW) {
      this.logger.warn('The Date of the Västtrafik answer differs from the local clock: not used');
      return { kind: 'clock', detail: Math.round(skew / MINUTE) };
    }
    return { at };
  }

  /** Whether the stop was found unknown (or refused) less than 30 min ago. */
  missingFor(stop, mono) {
    const entry = this.missing.get(stopKey(stop));
    return entry && mono - entry.mono < MISSING_RETRY - SITUATIONS_SLACK ? entry : null;
  }

  setMissing(stop, kind, status = null) {
    this.missing.set(stopKey(stop), {
      fingerprint: this.fingerprint(stop),
      mono: this.monotonic(),
      kind,
      status,
    });
    this.logger.warn(`Stop ${stopKey(stop)}: not read (${kind}), asked again in 30 min`);
  }

  learn(stop, name) {
    if (!name) return;
    this.learnt.set(stopKey(stop), { fingerprint: this.fingerprint(stop), name });
  }

  confirm(stop) {
    this.persisted.confirmed[stopKey(stop)] = this.fingerprint(stop);
  }

  isConfirmed(stop) {
    return this.persisted.confirmed[stopKey(stop)] === this.fingerprint(stop);
  }

  /** The departures of each stop: one request each. */
  async readAllDepartures(gen) {
    for (const stop of this.config.stops) {
      if (gen !== this.gen) return;
      const missing = this.missingFor(stop, this.monotonic());
      if (missing) {
        this.recordFailure(stop, 'dep', { kind: missing.kind, status: missing.status });
        continue;
      }
      const answer = await this.apiCall(
        'departures',
        departuresUrl(stop, this.urls.pr),
        gen,
        // The notes in English (Planera Resa speaks Swedish and English).
        { 'Accept-Language': 'en' },
      );
      if (answer === null || gen !== this.gen) return;
      await this.onDeparturesAnswer(stop, answer, gen);
    }
  }

  async onDeparturesAnswer(stop, answer, gen) {
    const key = stopKey(stop);
    if (!answer.ok && answer.kind === 'not_found' && this.isConfirmed(stop)) {
      // "No planned traffic in the imminent future" for a stop area known to
      // Västtrafik: no departure (an unknown gid never gets here).
      const fresh = this.freshness(answer);
      if (fresh.kind) {
        this.recordFailure(stop, 'dep', fresh);
        return;
      }
      await this.onDepartures(stop, [], fresh.at, gen);
      return;
    }
    if (!answer.ok) {
      let failed = answer;
      if (answer.kind === 'not_found' || (answer.kind === 'bad_request' && answer.error === 4102)) {
        failed = { kind: 'stop_missing' };
        this.setMissing(stop, failed.kind);
      } else if (answer.kind === 'bad_request') {
        // Another 400 concerns this stop's request only: asked again later.
        failed = { kind: 'bad_request', status: 400 };
        this.setMissing(stop, failed.kind, failed.status);
      }
      this.logger.warn(`Stop ${key}: departures not read (${answer.kind})`);
      this.recordFailure(stop, 'dep', failed);
      return;
    }
    const fresh = this.freshness(answer);
    if (fresh.kind) {
      this.recordFailure(stop, 'dep', fresh);
      return;
    }
    const read = readDepartures(answer.json);
    if (!read.ok) {
      this.logger.warn(`Stop ${key}: departures not published (${read.kind})`);
      this.recordFailure(stop, 'dep', read);
      return;
    }
    // A 200 for this gid: Västtrafik knows the stop area.
    this.confirm(stop);
    const result = stopDepartures(stop, read, fresh.at);
    this.learn(stop, result.name);
    await this.onDepartures(stop, result.departures, fresh.at, gen);
  }

  async onDepartures(stop, departures, at, gen) {
    const count = countWithin(departures);
    const language = this.config.language;
    this.setResult(stop, 'dep', {
      ok: true,
      readAt: at,
      readMono: this.monotonic(),
      count,
      next: departures[0] ?? null,
    });
    const ids = stopIds(this.gladys, stop);
    if (!this.isCreated(ids) || gen !== this.gen) return;
    // Every value at every read: a departure gone is replaced by its text
    // "no departure", never left behind.
    const states = [
      {
        device_feature_external_id: ids.feature(FEATURES.NEXT),
        text: departureText(departures[0], at, language, 'next'),
      },
      {
        device_feature_external_id: ids.feature(FEATURES.SECOND),
        text: departureText(departures[1], at, language, 'second'),
      },
      { device_feature_external_id: ids.feature(FEATURES.DEPARTURES), state: count },
      {
        device_feature_external_id: ids.feature(FEATURES.SUMMARY),
        text: summary(departures, at, language),
      },
    ];
    try {
      await this.bounded(() => this.gladys.publishStates(states));
    } catch (err) {
      this.logger.warn(`Stop ${stopKey(stop)}: departures not published (${err?.name ?? 'Error'})`);
    }
  }

  isCreated(ids) {
    return !!this.gladys.devices?.some((device) => device.external_id === ids.device);
  }

  /**
   * The situations of each stop that is due (every 5 min; a round within 5 s
   * of it counts), one request each; secondary, spaced out on failure, never
   * holding the departures. A stop skipped (pause, no token) stays due.
   */
  async readAllSituations(gen, start) {
    for (const stop of this.config.stops) {
      if (gen !== this.gen) return;
      const key = stopKey(stop);
      const due = this.situationsDue.get(key);
      if (due && start < due.dueMono - SITUATIONS_SLACK) continue;
      if (this.pausedFor('situations') > 0) {
        this.recordFailure(stop, 'situations', { kind: 'paused' });
        continue;
      }
      const answer = await this.apiCall('situations', situationsUrl(stop, this.urls.ts), gen);
      if (answer === null || gen !== this.gen) return;
      if (!answer.ok) {
        if (!['paused', 'token', 'refused', 'no_credentials', 'denied'].includes(answer.kind)) {
          this.situationsFailed(key, start);
        }
        this.logger.warn(`Stop ${key}: situations not read (${answer.kind})`);
        this.recordFailure(stop, 'situations', answer);
        continue;
      }
      const fresh = this.freshness(answer);
      const read = fresh.kind ? null : readSituations(answer.json);
      const kind = fresh.kind ?? (read.ok ? null : read.kind);
      if (kind) {
        this.situationsFailed(key, start);
        this.logger.warn(`Stop ${key}: situations not published (${kind})`);
        this.recordFailure(stop, 'situations', { kind, detail: fresh.detail });
        continue;
      }
      this.situationsDue.set(key, { dueMono: start + SITUATIONS_INTERVAL, level: 0 });
      await this.onSituations(stop, inEffect(stop, read.situations, fresh.at), fresh.at, gen);
    }
  }

  /** A failed situations read: the next one 5 min later, then doubled, bounded to 1 h. */
  situationsFailed(key, start) {
    const level = Math.min((this.situationsDue.get(key)?.level ?? 0) + 1, 10);
    const delay = Math.min(SITUATIONS_INTERVAL * 2 ** (level - 1), SITUATIONS_RETRY_MAX);
    this.situationsDue.set(key, { dueMono: start + delay, level });
  }

  async onSituations(stop, situations, at, gen) {
    this.setResult(stop, 'situations', {
      ok: true,
      readAt: at,
      readMono: this.monotonic(),
      count: situations.length,
    });
    const ids = stopIds(this.gladys, stop);
    if (this.isCreated(ids)) {
      try {
        await this.bounded(() =>
          this.gladys.publishStates([
            {
              device_feature_external_id: ids.feature(FEATURES.SITUATIONS),
              state: situations.length,
            },
            {
              device_feature_external_id: ids.feature(FEATURES.SITUATION_TEXT),
              text: situationText(situations, this.config.language),
            },
          ]),
        );
      } catch (err) {
        this.logger.warn(
          `Stop ${stopKey(stop)}: situations not published (${err?.name ?? 'Error'})`,
        );
      }
    }
    if (gen !== this.gen) return;
    await this.announceNew(stop, situations, at, gen);
  }

  /**
   * The scene trigger: a situation seen for the first time at this stop,
   * in effect, started within the 24 h before the read. The first read of a
   * stop (or of a changed one, or after an unreadable /data) only learns
   * what is there.
   */
  async announceNew(stop, situations, at, gen) {
    const key = stopKey(stop);
    const fingerprint = this.fingerprint(stop);
    const wall = this.now();
    const previous = this.persisted.stops[key];
    const baseline = !previous || previous.fingerprint !== fingerprint;
    const seen = baseline ? {} : previous.seen;
    const fresh = [];
    if (!baseline) {
      for (const situation of sortSituations(situations)) {
        if (seen[situation.id] !== undefined) continue;
        if (at - situation.start <= FRESH_SITUATION) fresh.push(situation);
      }
    }
    for (const situation of situations) seen[situation.id] = wall;
    // Bounded: entries not seen for 7 days go, then the oldest past SEEN_MAX.
    const kept = Object.entries(seen)
      .filter(([, when]) => wall - when <= SEEN_KEEP)
      .sort((a, b) => b[1] - a[1])
      .slice(0, SEEN_MAX);
    this.persisted.stops[key] = { fingerprint, seen: Object.fromEntries(kept) };
    // The numbers reach /data before the events leave: a process killed while
    // sending never announces them a second time.
    if (fresh.length > 0) await this.persist();
    const device = stopIds(this.gladys, stop).device;
    for (const situation of fresh.slice(0, SCENE_EVENTS_PER_READ)) {
      if (gen !== this.gen) return;
      try {
        await this.bounded(() =>
          this.gladys.publishSceneEvent(SCENE_TRIGGER, sceneData(device, situation)),
        );
      } catch (err) {
        this.logger.warn(`Stop ${key}: scene event not sent (${err?.name ?? 'Error'})`);
      }
    }
  }

  setResult(stop, part, value) {
    const key = stopKey(stop);
    const fingerprint = this.fingerprint(stop);
    const before = this.results.get(key);
    const entry =
      before && before.fingerprint === fingerprint
        ? before
        : { fingerprint, dep: null, situations: null };
    entry[part] = value;
    this.results.set(key, entry);
  }

  recordFailure(stop, part, result) {
    const before = this.results.get(stopKey(stop));
    const kept = before && before.fingerprint === this.fingerprint(stop) ? before[part] : null;
    let kind = result.kind;
    if (kind === 'denied') kind = part === 'dep' ? 'denied_departures' : 'denied_situations';
    this.setResult(stop, part, {
      ok: false,
      failure: { kind, status: result.status, detail: result.detail },
      // The last success, for the status: data from then.
      lastOkAt: kept?.ok ? kept.readAt : (kept?.lastOkAt ?? null),
      lastOkMono: kept?.ok ? kept.readMono : (kept?.lastOkMono ?? null),
    });
  }

  startPause(service, result) {
    const pause = this.persisted.pause[service] ?? {
      until: null,
      kind: null,
      status: null,
      level429: 0,
      level5xx: 0,
      levelDenied: 0,
    };
    pause.levelDenied = pause.levelDenied ?? 0;
    const wall = this.now();
    let duration;
    if (result.kind === 'denied') {
      pause.levelDenied = Math.min(pause.levelDenied + 1, 30);
      duration = Math.min(DENIED_FIRST * 2 ** (pause.levelDenied - 1), DENIED_MAX);
    } else {
      if (result.kind === 'rate') {
        pause.level429 = Math.min(pause.level429 + 1, 30);
        duration = PAUSE_429_FIRST * 2 ** (pause.level429 - 1);
      } else {
        pause.level5xx = Math.min(pause.level5xx + 1, 30);
        duration = PAUSE_5XX_FIRST * 2 ** (pause.level5xx - 1);
      }
      if (Number.isFinite(result.retryAfter) && result.retryAfter > duration) {
        duration = result.retryAfter;
      }
      duration = Math.min(PAUSE_MAX, Math.max(PAUSE_MIN, duration));
    }
    pause.kind = result.kind;
    pause.status = Number.isInteger(result.status) ? result.status : null;
    const mono = this.monotonic();
    // A shorter pause never replaces a longer one.
    this.pauseUntilMono[service] = Math.max(this.pauseUntilMono[service] ?? 0, mono + duration);
    pause.until = wall + (this.pauseUntilMono[service] - mono);
    this.persisted.pause[service] = pause;
  }

  // --- Status ----------------------------------------------------------------

  /** Departures older than this are said stale: 3 intervals, 5 minutes at least. */
  staleAfter() {
    return Math.max(3 * this.interval, 5 * MINUTE);
  }

  composeStatus() {
    const config = this.config;
    if (!config) return { connected: false, message: M.starting };
    const lines = { en: [], fr: [] };
    const push = (en, fr) => {
      lines.en.push(en);
      lines.fr.push(fr);
    };
    const mono = this.monotonic();
    const wall = this.now();
    const toWall = (m) => wall + (m - mono);
    const staleAfter = this.staleAfter();
    const situationsStale = SITUATIONS_RETRY_MAX + 10 * MINUTE;
    let anyOk = false;
    if (!config.credentials) {
      push(
        `${failure('no_credentials', null, 'en')}.`,
        `${failure('no_credentials', null, 'fr')}.`,
      );
    } else if (this.isRefused()) {
      push(`${failure('refused', null, 'en')}.`, `${failure('refused', null, 'fr')}.`);
    }
    const WHO = {
      token: { en: 'Access token', fr: "Jeton d'accès" },
      departures: { en: 'Departures', fr: 'Départs' },
      situations: { en: 'Traffic situations', fr: 'Perturbations' },
    };
    for (const service of SERVICES) {
      const paused = this.pausedFor(service, mono);
      if (paused <= 0) continue;
      let kind = this.persisted.pause[service]?.kind ?? 'rate';
      if (kind === 'denied')
        kind = service === 'situations' ? 'denied_situations' : 'denied_departures';
      const status = this.persisted.pause[service]?.status ?? null;
      const who = WHO[service];
      push(
        `${who.en}: ${failure(kind, status, 'en')}; paused until ${formatTime(wall + paused, 'en')}.`,
        `${who.fr} : ${failure(kind, status, 'fr')} ; en pause jusqu'à ${formatTime(wall + paused, 'fr')}.`,
      );
    }
    const why = (f) => {
      const text = { en: failure(f.kind, f.status, 'en'), fr: failure(f.kind, f.status, 'fr') };
      if (f.kind === 'clock' && Number.isFinite(f.detail)) {
        text.en += ` (${f.detail > 0 ? '+' : ''}${f.detail} min)`;
        text.fr += ` (${f.detail > 0 ? '+' : ''}${f.detail} min)`;
      }
      return text;
    };
    const since = (r, limit) =>
      r.lastOkAt !== null
        ? {
            en: `; last data ${formatTime(r.lastOkAt, 'en')}${mono - r.lastOkMono > limit ? ', stale' : ''}, nothing published since`,
            fr: ` ; dernières données ${formatTime(r.lastOkAt, 'fr')}${mono - r.lastOkMono > limit ? ', périmées' : ''}, rien publié depuis`,
          }
        : { en: '; no data yet', fr: ' ; pas encore de données' };
    const names = this.names();
    for (const stop of config.stops) {
      const key = stopKey(stop);
      const name = {
        en: stopLabel(stop, 'en', names.get(key)),
        fr: stopLabel(stop, 'fr', names.get(key)),
      };
      const result = this.results.get(key);
      const dep = result?.dep ?? null;
      const situations = result?.situations ?? null;
      let depText;
      if (!dep) depText = { en: 'departures not read yet', fr: 'départs pas encore lus' };
      else if (dep.ok) {
        const stale = mono - dep.readMono > staleAfter;
        if (!stale) anyOk = true;
        const next = dep.next
          ? {
              en: `next in ${dep.next.minutes} min (${dep.next.label})`,
              fr: `prochain dans ${dep.next.minutes} min (${dep.next.label})`,
            }
          : { en: 'no departure', fr: 'aucun départ' };
        depText = {
          en: `${next.en}, ${dep.count} departure(s) within 30 min, read ${formatTime(dep.readAt, 'en')}${stale ? ' (stale)' : ''}`,
          fr: `${next.fr}, ${dep.count} départ(s) dans les 30 min, lu ${formatTime(dep.readAt, 'fr')}${stale ? ' (périmé)' : ''}`,
        };
      } else {
        const w = why(dep.failure);
        const s = since(dep, staleAfter);
        depText = { en: `departures: ${w.en}${s.en}`, fr: `départs : ${w.fr}${s.fr}` };
      }
      let situationsText;
      if (!situations) {
        situationsText = {
          en: 'traffic situations not read yet',
          fr: 'perturbations pas encore lues',
        };
      } else if (situations.ok) {
        const stale = mono - situations.readMono > situationsStale;
        situationsText = {
          en: `${situations.count} traffic situation(s), read ${formatTime(situations.readAt, 'en')}${stale ? ' (stale)' : ''}`,
          fr: `${situations.count} perturbation(s), lu ${formatTime(situations.readAt, 'fr')}${stale ? ' (périmé)' : ''}`,
        };
      } else {
        const w = why(situations.failure);
        const s = since(situations, situationsStale);
        situationsText = {
          en: `traffic situations: ${w.en}${s.en}`,
          fr: `perturbations : ${w.fr}${s.fr}`,
        };
      }
      push(
        `${name.en}: ${depText.en}; ${situationsText.en}.`,
        `${name.fr} : ${depText.fr} ; ${situationsText.fr}.`,
      );
    }
    // Devices of gids no longer watched: never updated again.
    const current = new Set(config.stops.map((s) => stopIds(this.gladys, s).device));
    const old = (this.gladys.devices ?? []).filter(
      (d) => isStopDevice(this.gladys, d?.external_id) && !current.has(d.external_id),
    );
    if (old.length > 0) {
      const list = old.map((d) => d.name).join(', ');
      push(
        `Not updated any more (no longer in the configuration), delete in Gladys: ${list}.`,
        `Plus mis à jour (retiré de la configuration), à supprimer dans Gladys : ${list}.`,
      );
    }
    if (this.nextDueMono !== null) {
      push(
        `Next read ${formatTime(toWall(this.nextDueMono), 'en')}.`,
        `Prochaine lecture ${formatTime(toWall(this.nextDueMono), 'fr')}.`,
      );
    }
    if (config.errors.length > 0) {
      const errors = configErrors(config.errors);
      push(`Configuration: ${errors.en}.`, `Configuration : ${errors.fr}.`);
    }
    if (this.dataTells === false && this.lastAttemptMono === null) {
      push(
        '/data does not tell when Västtrafik was last read: the first read waits 30 s after the start.',
        '/data ne dit pas quand Västtrafik a été lu : la première lecture attend 30 s après le démarrage.',
      );
    }
    if (this.saveFailed) {
      push(
        'The state could not be written in /data: a restart may read sooner than the interval.',
        "L'état n'a pas pu être écrit dans /data : un redémarrage peut lire plus tôt que l'intervalle.",
      );
    }
    if (this.storeStatus === 'unreadable') {
      push(
        'The state file of /data is unreadable: left untouched, the integration runs from memory.',
        "Le fichier d'état de /data est illisible : laissé tel quel, l'intégration tourne en mémoire.",
      );
    }
    const message = {};
    for (const lang of LANGS)
      message[lang] = [...lines[lang].join(' ')].slice(0, STATUS_MAX).join('');
    return { connected: anyOk, message };
  }

  async updateStatus(gen) {
    const { connected, message } = this.composeStatus();
    await this.setStatus(connected, message, gen);
  }

  async setStatus(connected, message, gen) {
    if (gen !== this.gen) return;
    const key = JSON.stringify([connected, message]);
    if (key === this.lastStatus) return;
    try {
      await this.bounded(() => this.gladys.setConnectionStatus(connected, message));
      this.lastStatus = key;
    } catch (err) {
      this.logger.warn(`Status not published (${err?.name ?? 'Error'})`);
    }
  }
}

/** The flat data of the scene trigger (≤ 30 keys, texts bounded). */
export function sceneData(device, situation) {
  const text = (value) => [...String(value ?? '')].slice(0, SCENE_TEXT_MAX).join('');
  return {
    device,
    situation_number: text(situation.id),
    severity: text(situation.severity),
    title: text(situation.title),
    description: text(situation.description),
    lines: text(situation.lines.join(', ')),
  };
}
