// -----------------------------------------------------------------------------
// The Västtrafik developer portal: the OAuth 2 token server (client
// credentials), Planera Resa v4 (departures of a stop area) and Traffic
// Situations v1 (situations of a stop area). One request with an honest
// User-Agent, a bounded time and a bounded body (cut before it is read in
// full); then each answer read strictly into small objects. Nothing here
// retries, waits or keeps state: the app paces the requests and decides.
//
// As documented by Västtrafik (portal guide "OAuth2", the OpenAPI definition
// of Planera Resa v4 and the Swagger definition of Traffic Situations v1
// served by developer.vasttrafik.se, github.com/vasttrafik/api-pr-docs), read
// on 2026-12-03; no real key was used for this version:
//   - POST /token, `Authorization: Basic base64(id:secret)`,
//     `grant_type=client_credentials` → `{ access_token, expires_in: 86400,
//     token_type: "Bearer" }`; a request without a valid token gets 401;
//   - departures: 200 `{ results, pagination, links }`, 400 with an
//     `errorCode` (4102 invalid stop area gid...), 404 "stop area not found,
//     or no planned traffic in the imminent future", 500/501/503;
//   - situations: 200 an array of situations, 400, 500.
//
// The identifier, the secret and the token travel in headers only: never in
// a URL, a log, an error, /data nor the status.
// -----------------------------------------------------------------------------

import {
  DEPARTURES_LIMIT,
  MAX_BODY_BYTES,
  MAX_ITEMS,
  PAUSE_MAX,
  PER_LINE_AND_DIRECTION,
  PR_URL,
  REQUEST_TIMEOUT,
  TIME_SPAN_MINUTES,
  TOKEN_LIFE_MAX,
  TOKEN_LIFE_MIN,
  TOKEN_MAX_CHARS,
  TOKEN_URL,
  TS_URL,
  USER_AGENT,
} from './constants.js';
import { readTime } from './time.js';

const RETRY_AFTER_MAX_SECONDS = PAUSE_MAX / 1000;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const TEXT_MAX = 2000;
const TOKEN_PATTERN = /^[A-Za-z0-9._~+/=-]+$/;
const GID = /^\d{16}$/;

/** The departures of a stop area (platforms filtered by Planera Resa). */
export function departuresUrl(stop, base = PR_URL) {
  const params = new URLSearchParams({
    timeSpanInMinutes: String(TIME_SPAN_MINUTES),
    maxDeparturesPerLineAndDirection: String(PER_LINE_AND_DIRECTION),
    limit: String(DEPARTURES_LIMIT),
    offset: '0',
  });
  if (stop.platforms.length > 0) params.set('platforms', stop.platforms.join(','));
  return `${base}/stop-areas/${stop.gid}/departures?${params}`;
}

/** The traffic situations of a stop area (all its stop points). */
export const situationsUrl = (stop, base = TS_URL) =>
  `${base}/traffic-situations/stoparea/${stop.gid}`;

/**
 * One request. Resolves `{ ok: true, json, serverDate }` or `{ ok: false,
 * kind, status?, retryAfter?, error?, serverDate }`, `kind` among `network`,
 * `timeout`, `rate` (429), `server` (5xx), `denied` (401/403), `not_found`
 * (404), `bad_request` (400, with the `errorCode` or OAuth `error` of its
 * body when readable), `http` (other status), `format`, `too_big`. Never
 * throws, never says the URL nor a header.
 */
export async function request(
  target,
  { method = 'GET', headers = {}, body, fetchImpl = fetch, timers = globalThis } = {},
) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = timers.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT);
  let response;
  try {
    response = await fetchImpl(target, {
      method,
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, ...headers },
      body,
      redirect: 'error',
      signal: controller.signal,
    });
  } catch {
    timers.clearTimeout(timer);
    return { ok: false, kind: timedOut ? 'timeout' : 'network', serverDate: null };
  }
  const serverDate = readHttpDate(response.headers.get('date'));
  const base = { serverDate, status: response.status };
  try {
    if (response.status === 429 || response.status >= 500) {
      const retryAfter = readRetryAfter(response.headers.get('retry-after'), serverDate);
      return { ok: false, kind: response.status === 429 ? 'rate' : 'server', retryAfter, ...base };
    }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, kind: 'denied', ...base };
    }
    if (response.status === 404) return { ok: false, kind: 'not_found', ...base };
    if (response.status !== 200 && response.status !== 400) {
      return { ok: false, kind: 'http', ...base };
    }
    const type = response.headers.get('content-type') ?? '';
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      return { ok: false, kind: response.status === 400 ? 'bad_request' : 'too_big', ...base };
    }
    const text = await readBounded(response);
    let json;
    if (text !== null && /\bjson\b/i.test(type)) {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
    }
    if (response.status === 400) {
      return { ok: false, kind: 'bad_request', error: readErrorCode(json), ...base };
    }
    if (text === null) return { ok: false, kind: 'too_big', ...base };
    if (json === undefined) return { ok: false, kind: 'format', ...base };
    return { ok: true, json, ...base };
  } catch {
    return { ok: false, kind: timedOut ? 'timeout' : 'network', ...base };
  } finally {
    timers.clearTimeout(timer);
    // A body left unread is released, never kept open.
    response.body?.cancel?.().catch?.(() => {});
  }
}

/** The error of a 400: Planera Resa `errorCode` (a number) or OAuth `error` (a word). */
function readErrorCode(json) {
  if (!isObject(json)) return null;
  if (Number.isInteger(json.errorCode) && json.errorCode >= 0 && json.errorCode < 100000) {
    return json.errorCode;
  }
  if (typeof json.error === 'string' && /^[a-z_]{1,40}$/.test(json.error)) return json.error;
  return null;
}

/** The body as text, or `null` past `max` bytes (the rest never read). */
async function readBounded(response, max = MAX_BODY_BYTES) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

/** An HTTP date (`Thu, 03 Dec 2026 08:14:55 GMT`) in ms, or `null`. */
export function readHttpDate(value) {
  if (
    typeof value !== 'string' ||
    !/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value.trim())
  ) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** `Retry-After` in ms (seconds or an HTTP date read against the server's). */
export function readRetryAfter(value, serverDate) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Math.min(Number(text), RETRY_AFTER_MAX_SECONDS) * 1000;
  const at = readHttpDate(text);
  if (at !== null && serverDate !== null) return Math.max(0, at - serverDate);
  return null;
}

/** A text from the API, bounded, without control bytes; `''` when absent. */
export function readString(value, max = TEXT_MAX) {
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
  if (typeof value !== 'string') return '';
  const clean = value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return [...clean].slice(0, max).join('');
}

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/** A list: an array (absent or null: empty); `null` when something else or too long. */
function readList(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return null;
  return value;
}

/** A boolean flag: absent or null is `fallback`; anything but a boolean is `undefined`. */
function readFlag(value, fallback = false) {
  if (value === undefined || value === null) return fallback;
  return typeof value === 'boolean' ? value : undefined;
}

// --- Token ---------------------------------------------------------------------

/** `Authorization: Basic base64(identifier:secret)`, as the portal's guide shows. */
export const basicAuth = (credentials) =>
  `Basic ${Buffer.from(`${credentials.id}:${credentials.secret}`, 'utf8').toString('base64')}`;

/** The `exp` of a JWT (seconds), or `null` (a token need not be a JWT). */
export function jwtExpiry(token) {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[1].length > 4096) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return isObject(claims) && Number.isInteger(claims.exp) && claims.exp > 0 ? claims.exp : null;
  } catch {
    return null;
  }
}

/**
 * The answer of the token server: `{ ok: true, token, life }` (`life` in ms,
 * or `null` when no lifetime can be read: the token is then used until a 401),
 * or `{ ok: false, kind }`. `refused`: 401, or a 400 whose OAuth error is
 * `invalid_client` / `unauthorized_client` (the identifier or the secret).
 * Another 400 or a 403 is not a refusal of the credentials (`http`).
 */
export function readToken(answer) {
  if (!answer.ok) {
    if (answer.kind === 'denied' && answer.status === 401) return { ok: false, kind: 'refused' };
    if (
      answer.kind === 'bad_request' &&
      ['invalid_client', 'unauthorized_client'].includes(answer.error)
    ) {
      return { ok: false, kind: 'refused' };
    }
    if (answer.kind === 'denied' || answer.kind === 'bad_request' || answer.kind === 'not_found') {
      return { ok: false, kind: 'http', status: answer.status };
    }
    return answer;
  }
  const json = answer.json;
  if (!isObject(json)) return { ok: false, kind: 'format' };
  const token = json.access_token;
  if (
    typeof token !== 'string' ||
    token.length < 16 ||
    token.length > TOKEN_MAX_CHARS ||
    !TOKEN_PATTERN.test(token)
  ) {
    return { ok: false, kind: 'format' };
  }
  if (
    json.token_type !== undefined &&
    (typeof json.token_type !== 'string' || json.token_type.toLowerCase() !== 'bearer')
  ) {
    return { ok: false, kind: 'format' };
  }
  let life = null;
  const seconds = json.expires_in;
  if (Number.isInteger(seconds) && seconds >= TOKEN_LIFE_MIN && seconds <= TOKEN_LIFE_MAX) {
    life = seconds * 1000;
  } else {
    // The `exp` of the JWT, against the `Date` of the same server (never the local clock).
    const exp = jwtExpiry(token);
    if (exp !== null && answer.serverDate !== null) {
      const left = exp * 1000 - answer.serverDate;
      if (left >= TOKEN_LIFE_MIN * 1000 && left <= TOKEN_LIFE_MAX * 1000) life = left;
    }
  }
  return { ok: true, token, life };
}

/** The body of a token request. */
export const TOKEN_BODY = 'grant_type=client_credentials';
export { TOKEN_URL };

// --- Planera Resa: departures --------------------------------------------------

const TRANSPORT_MODES = ['tram', 'bus', 'ferry', 'train', 'taxi', 'walk', 'unknown', 'none'];

/** One departure, or `null` when it lacks what places it. */
export function readDeparture(item) {
  if (!isObject(item)) return null;
  const planned = readTime(item.plannedTime);
  if (planned === null) return null;
  let estimated = null;
  if (item.estimatedTime !== undefined && item.estimatedTime !== null) {
    estimated = readTime(item.estimatedTime);
    if (estimated === null) return null;
  }
  const cancelled = readFlag(item.isCancelled);
  const partCancelled = readFlag(item.isPartCancelled);
  if (cancelled === undefined || partCancelled === undefined) return null;
  const journey = item.serviceJourney;
  if (!isObject(journey) || typeof journey.gid !== 'string' || !GID.test(journey.gid)) return null;
  const line = isObject(journey.line) ? journey.line : {};
  const label =
    readString(line.shortName, 20) || readString(line.designation, 20) || readString(line.name, 40);
  if (!label) return null;
  const details = isObject(journey.directionDetails) ? journey.directionDetails : {};
  const stopPoint = isObject(item.stopPoint) ? item.stopPoint : null;
  if (!stopPoint) return null;
  const moved = isObject(item.realtimeStopPoint) ? item.realtimeStopPoint : null;
  const mode = typeof line.transportMode === 'string' ? line.transportMode.toLowerCase() : '';
  return {
    id: journey.gid,
    label,
    designation: readString(line.designation, 20) || label,
    mode: TRANSPORT_MODES.includes(mode) ? mode : '',
    headsign: readString(details.shortDirection, 80) || readString(journey.direction, 80),
    stopName: readString(stopPoint.name, 80),
    platform: readString(moved?.platform ?? stopPoint.platform, 8),
    planned,
    estimated,
    // Real time first (Planera Resa docs 6.2.1), the planned time otherwise.
    time: estimated ?? planned,
    cancelled,
    partCancelled,
  };
}

/**
 * A departures answer: `{ ok: true, departures }`, or `{ ok: false, kind }`
 * (`format`, `unreadable`: a departure that cannot be read, nothing published
 * short).
 */
export function readDepartures(json) {
  if (!isObject(json)) return { ok: false, kind: 'format' };
  const list = readList(json.results);
  if (!list) return { ok: false, kind: 'format' };
  const departures = [];
  for (const item of list) {
    const departure = readDeparture(item);
    if (!departure) return { ok: false, kind: 'unreadable' };
    departures.push(departure);
  }
  return { ok: true, departures };
}

// --- Traffic Situations --------------------------------------------------------

const SEVERITIES = ['severe', 'normal', 'slight'];

/** One traffic situation, or `null` when it lacks its number, its start or its title. */
export function readSituation(item) {
  if (!isObject(item)) return null;
  const number = typeof item.situationNumber === 'string' ? item.situationNumber.trim() : '';
  if (!/^[A-Za-z0-9-]{1,40}$/.test(number)) return null;
  const start = readTime(item.startTime);
  if (start === null) return null;
  let end = null;
  if (item.endTime !== undefined && item.endTime !== null) {
    end = readTime(item.endTime);
    if (end === null) return null;
  }
  const title = readString(item.title, 400);
  if (!title) return null;
  const severity =
    typeof item.severity === 'string' && SEVERITIES.includes(item.severity.toLowerCase())
      ? item.severity.toLowerCase()
      : 'unknown';
  const lines = (readList(item.affectedLines) ?? [])
    .slice(0, 100)
    .filter(isObject)
    .map((l) => readString(l.designation, 20) || readString(l.name, 40))
    .filter(Boolean);
  return {
    id: number,
    title,
    description: readString(item.description, 900),
    severity,
    start,
    end,
    created: readTime(item.creationTime),
    lines,
  };
}

/**
 * A situations answer: `{ ok: true, situations }` (each number once), or
 * `{ ok: false, kind }` (`format`, `unreadable`).
 */
export function readSituations(json) {
  if (!Array.isArray(json)) return { ok: false, kind: 'format' };
  const list = readList(json);
  if (!list) return { ok: false, kind: 'format' };
  const situations = [];
  for (const item of list) {
    const situation = readSituation(item);
    if (!situation) return { ok: false, kind: 'unreadable' };
    if (!situations.some((s) => s.id === situation.id)) situations.push(situation);
  }
  return { ok: true, situations };
}
