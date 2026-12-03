// -----------------------------------------------------------------------------
// The app against the SDK's fake Gladys, a scripted Västtrafik and a virtual
// clock (gladys-testkit `testClock`: each clock read moves 1 µs, timers fire
// only through `advance`). Västtrafik answers through a `world(call, api)`
// function: a JSON body (200, dated by the virtual clock), a Response,
// 'timeout' (never answers), 'network' (refused), or a promise of one of them.
//
// The answers are built after the official definitions (Planera Resa v4
// OpenAPI, Traffic Situations v1 Swagger, the portal's OAuth 2 guide): no
// real key in this project.
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { VasttrafikApp } from '../../src/app.js';
import { normalizeConfig } from '../../src/config.js';
import { buildDevices } from '../../src/devices.js';
import { createMemoryStore } from '../../src/store.js';
import { settle, testClock } from '../kit/clock.mjs';

export const SELECTOR = 'vasttrafik';
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

/** Test credentials only (never real ones). */
export const CLIENT_ID = 'TestClientId0123456789abcd';
export const CLIENT_SECRET = 'TestSecret9876543210zyxw';

/** Brunnsparken (the example of the Planera Resa docs). */
export const GID = '9021014001760000';

export const HOME = {
  client_id: CLIENT_ID,
  client_secret: CLIENT_SECRET,
  stop1_gid: GID,
};

/** A Thursday morning in Göteborg: 09:14:55 CET. */
export const START = Date.parse('2026-12-03T08:14:55Z');

/** The time `begin` lets the first round run (requests 1 s apart). */
export const BEGIN = 20 * SECOND;

/** An RFC 3339 time in Swedish winter time, as Planera Resa sends it. */
export const rfc = (ms) => {
  const local = new Date(ms + HOUR).toISOString().replace('Z', '+01:00');
  return local.replace(/\.(\d{3})/, '.$10000');
};

/** A feature id and a device id. */
export const F = (slot, gid, key) => `ext:${SELECTOR}:stop:${slot}-${gid}:${key}`;
export const D = (slot, gid) => `ext:${SELECTOR}:stop:${slot}-${gid}`;

let journeySeq = 0;
/** One departure (the departures model of Planera Resa v4), `minutes` ahead of `now`. */
export function departure(now, minutes, over = {}) {
  const { line = {}, late = 0, realtime = true, direction = 'Kortedala', ...rest } = over;
  journeySeq += 1;
  const planned = now + minutes * MINUTE;
  return {
    detailsReference: 'V3eyJUIjpbeyJSIjoiMXw0MjczN3w3fDgwfDIxMDQyMDIyIn1dfQ',
    serviceJourney: {
      gid: `90150140${String(journeySeq).padStart(8, '0')}`,
      direction: `${direction} via Centralstationen`,
      directionDetails: {
        fullDirection: `${direction} via Centralstationen`,
        shortDirection: direction,
        via: 'Centralstationen',
      },
      line: {
        gid: '9011014500600000',
        name: '6',
        shortName: '6',
        designation: '6',
        backgroundColor: '#f39200',
        foregroundColor: '#ffffff',
        borderColor: '#f39200',
        transportMode: 'tram',
        transportSubMode: 'none',
        isWheelchairAccessible: true,
        isRealtimeJourney: false,
        ...line,
      },
    },
    stopPoint: {
      gid: '9022014001760003',
      name: 'Brunnsparken',
      platform: 'C',
      latitude: 57.706,
      longitude: 11.968,
    },
    plannedTime: rfc(planned),
    estimatedTime: realtime ? rfc(planned + late * MINUTE) : null,
    estimatedOtherwisePlannedTime: rfc(planned + (realtime ? late : 0) * MINUTE),
    isCancelled: false,
    isPartCancelled: false,
    ...rest,
  };
}
export const departuresDoc = (results) => ({
  results,
  pagination: { limit: 40, offset: 0, size: results.length },
  links: { previous: null, next: null, current: null },
});

/** One traffic situation (TrafficSituationApiModel), started 10 min before `now`. */
export function situation(n, now, over = {}) {
  return {
    situationNumber: String(2001186000 + n),
    creationTime: rfc(now - 15 * MINUTE),
    startTime: rfc(now - 10 * MINUTE),
    endTime: rfc(now + 2 * HOUR),
    severity: 'normal',
    title: `Linje 6, synthetic situation ${n}`,
    description: 'Närmaste hållplats är Domkyrkan.',
    affectedStopPoints: [],
    affectedLines: [
      {
        gid: '9011014500600000',
        designation: '6',
        name: '6',
        directions: [],
        municipalities: [],
        affectedStopPointGids: [],
      },
    ],
    affectedJourneys: [],
    ...over,
  };
}

/** A token answer as the portal's guide shows it (a JWT-looking opaque string). */
export const tokenDoc = (n = 1, over = {}) => ({
  access_token: `eyJ4NXQiOiJaV05sT.test-token-${n}.c2lnbmF0dXJl`,
  scope: 'default',
  token_type: 'Bearer',
  expires_in: 86400,
  ...over,
});

export function json(body, { status = 200, date, headers = {} } = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...(date === null || date === undefined ? {} : { date: new Date(date).toUTCString() }),
      ...headers,
    },
  });
}

const abortable = (signal, kind) =>
  new Promise((_, reject) => {
    if (kind === 'network') reject(new TypeError('fetch failed'));
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });

/** The API of a request: `token`, `departures`, `situations`. */
export function kindOf(url) {
  const u = new URL(url);
  if (u.pathname === '/token') return 'token';
  if (/^\/pr\/v4\/stop-areas\/\d{16}\/departures$/.test(u.pathname)) return 'departures';
  if (/^\/ts\/v1\/traffic-situations\/stoparea\/\d{16}$/.test(u.pathname)) return 'situations';
  return 'other';
}

/** Line 11 (tram). */
export const ELEVEN = { name: '11', shortName: '11', designation: '11' };

/** The default Västtrafik: a token, a tram in 4 and 11 min, no situation. */
export function defaultWorld(call, api) {
  const now = api.clock.now();
  switch (call.kind) {
    case 'token':
      return tokenDoc(api.count('token'));
    case 'departures':
      return departuresDoc([
        departure(now, 4),
        departure(now, 11, { line: ELEVEN, direction: 'Saltholmen' }),
      ]);
    case 'situations':
      return [];
    default:
      return 'network';
  }
}

/** A scripted Västtrafik: every request is recorded with the virtual time. */
export function createApi(world = defaultWorld) {
  const api = { world, calls: [], open: 0, peak: 0, clock: null };
  api.fetch = async (url, init) => {
    const u = new URL(String(url));
    const call = {
      url: String(url),
      kind: kindOf(String(url)),
      params: u.searchParams,
      path: u.pathname,
      init,
      auth: init?.headers?.Authorization ?? null,
      at: api.clock.elapsed,
      wall: api.clock.now(),
    };
    api.calls.push(call);
    api.open += 1;
    api.peak = Math.max(api.peak, api.open);
    try {
      const answer = await api.world(call, api);
      if (answer === 'timeout' || answer === 'network') {
        return await abortable(init?.signal, answer);
      }
      if (answer instanceof Response) return answer;
      return json(answer, { date: api.clock.now() });
    } finally {
      api.open -= 1;
    }
  };
  api.count = (kind) => api.calls.filter((c) => c.kind === kind).length;
  return api;
}

/** The devices of a configuration as created by the user in Gladys. */
export function createdDevices(config) {
  const gladys = createFakeGladys({ selector: SELECTOR });
  return buildDevices(gladys, normalizeConfig(config));
}

export async function setup({
  config = HOME,
  devices,
  store = createMemoryStore(),
  api = createApi(),
  created = true,
  start = START,
  wall = { offset: 0 },
} = {}) {
  const gladys = createFakeGladys({
    selector: SELECTOR,
    config,
    devices: devices ?? (created ? createdDevices(config) : []),
  });
  await gladys.connect();
  const clock = testClock({ start });
  clock.wall = () => clock.now() + wall.offset;
  api.clock = clock;
  const lines = [];
  const log = (...args) => lines.push(args.map(String).join(' '));
  const app = new VasttrafikApp({
    gladys,
    logger: { lines, info: log, warn: log, error: log, debug: log },
    now: () => clock.wall(),
    monotonic: clock.monotonic,
    timers: clock.timers,
    store,
    fetchImpl: api.fetch,
  });
  const wait = async (ms) => {
    await clock.advance(ms);
    await settle(10);
  };
  /** Starts and lets the first round end. */
  const begin = async (cfg = config) => {
    await app.start(cfg);
    await wait(0);
    await wait(BEGIN);
  };
  return { app, gladys, fake: gladys.fake, clock, store, api, wait, begin, lines, wall };
}

/** The values published for a feature, in order. */
export const published = (fake, id) =>
  fake.states
    .filter((s) => s.device_feature_external_id === id)
    .map((s) => (s.text !== undefined ? s.text : s.state));

/** The "new situation" scene events. */
export const situationEvents = (fake) => fake.sceneEvents.filter((e) => e.key === 'new_situation');

/** The status message in English. */
export const statusEn = (fake) => fake.connectionStatus?.message?.en ?? '';
