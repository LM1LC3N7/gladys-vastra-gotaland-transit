// -----------------------------------------------------------------------------
// The configuration filled in by the user, read strictly: an empty field is
// absent (never 0), a number is a plain decimal, a gid holds 16 digits. A
// refused field is named by its key, never echoed back; the client
// identifier and the secret are never echoed, logged nor kept anywhere but
// in memory.
// -----------------------------------------------------------------------------

import {
  CREDENTIAL_PATTERN,
  LINES_MAX,
  LINE_PATTERN,
  NAME_MAX,
  PLATFORMS_MAX,
  PLATFORM_PATTERN,
  REFRESH_DEFAULT,
  REFRESH_MAX,
  REFRESH_MIN,
  STOP_AREA_GID,
  STOP_SLOTS,
} from './constants.js';

export const LANGUAGES = ['en', 'fr'];

// Any control character (C0, DEL, C1): never in a name, an id or a credential.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** The keys of the fields of a watched stop (manifest `config_schema`). */
export const stopKeys = (slot) => ({
  name: `stop${slot}_name`,
  gid: `stop${slot}_gid`,
  platforms: `stop${slot}_platforms`,
  lines: `stop${slot}_lines`,
});

const isBlank = (value) =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

/**
 * A number typed by the user: `null` when blank, `NaN` when not a plain
 * decimal (`Number('')` is 0, `Number('1e3')` 1000: both refused here).
 */
export function readNumber(value) {
  if (isBlank(value)) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string') return NaN;
  const text = value.trim();
  return /^[-+]?\d{1,7}(\.\d{1,6})?$/.test(text) ? Number(text) : NaN;
}

/** A whole number in a range: the default when blank, `undefined` when refused. */
function readInteger(value, min, max, fallback) {
  const number = readNumber(value);
  if (number === null) return fallback;
  if (Number.isNaN(number) || !Number.isInteger(number) || number < min || number > max) {
    return undefined;
  }
  return number;
}

/** A free text: `null` when blank, `undefined` when refused (control byte). */
function readText(value) {
  if (isBlank(value)) return null;
  if (typeof value !== 'string' || CONTROL.test(value)) return undefined;
  return value.trim().replace(/\s+/g, ' ');
}

/** A client identifier or secret: `null` when blank, `undefined` when refused. */
export function readCredential(value) {
  if (isBlank(value)) return null;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return CREDENTIAL_PATTERN.test(text) ? text : undefined;
}

/** The same line, whatever the case: "grön" and "GRÖN". */
export const lineKey = (text) => text.toLocaleUpperCase('sv-SE');

/** A comma or semicolon separated list, unique, bounded: `{ items }` or `{ error }`. */
function readList(value, pattern, max, normalize, codes) {
  if (isBlank(value)) return { items: [] };
  if (typeof value !== 'string' || CONTROL.test(value)) return { error: codes.invalid };
  const items = [];
  for (const part of value.split(/[,;]/)) {
    const text = part.trim().replace(/\s+/g, ' ');
    if (!text) continue;
    if (!pattern.test(text)) return { error: codes.invalid };
    const item = normalize(text);
    if (!items.includes(item)) items.push(item);
  }
  if (items.length > max) return { error: codes.tooMany };
  return { items };
}

function readStop(raw, slot) {
  const keys = stopKeys(slot);
  const value = raw[keys.gid];
  if (isBlank(value)) return {};
  const errors = [];
  // A gid has 16 digits: past 2^53 a number has lost its last digits.
  const gid = typeof value === 'string' ? value.trim() : null;
  if (gid === null || !STOP_AREA_GID.test(gid))
    errors.push({ field: keys.gid, code: 'gid_invalid' });
  const platforms = readList(raw[keys.platforms], PLATFORM_PATTERN, PLATFORMS_MAX, (p) => p, {
    invalid: 'platforms_invalid',
    tooMany: 'platforms_too_many',
  });
  if (platforms.error) errors.push({ field: keys.platforms, code: platforms.error });
  const lines = readList(raw[keys.lines], LINE_PATTERN, LINES_MAX, lineKey, {
    invalid: 'lines_invalid',
    tooMany: 'lines_too_many',
  });
  if (lines.error) errors.push({ field: keys.lines, code: lines.error });
  const name = readText(raw[keys.name]);
  if (name === undefined || (name && [...name].length > NAME_MAX)) {
    errors.push({ field: keys.name, code: 'name_invalid' });
  }
  if (errors.length > 0) return { errors };
  return {
    stop: {
      slot,
      gid,
      name: name || null,
      platforms: platforms.items,
      lines: lines.items,
    },
    errors: [],
  };
}

/**
 * The configuration the app runs with. `stops` holds the valid ones only;
 * `errors` names each refused field (never its value). A refused identifier
 * or secret counts as none: nothing is sent with it.
 */
export function normalizeConfig(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const errors = [];
  const language = LANGUAGES.includes(source.language) ? source.language : 'en';
  let refreshSeconds = readInteger(source.refresh_seconds, REFRESH_MIN, REFRESH_MAX, null);
  if (refreshSeconds === undefined) {
    errors.push({ field: 'refresh_seconds', code: 'refresh' });
  }
  refreshSeconds = refreshSeconds ?? REFRESH_DEFAULT;
  const credentials = {};
  for (const [name, field] of [
    ['id', 'client_id'],
    ['secret', 'client_secret'],
  ]) {
    const value = readCredential(source[field]);
    if (value === undefined) errors.push({ field, code: 'credential_invalid' });
    credentials[name] = value ?? null;
  }
  // One without the other is never sent (a secret alone is refused).
  if (!credentials.id !== !credentials.secret) {
    const missing = credentials.id ? 'client_secret' : 'client_id';
    if (!errors.some((e) => e.field === missing)) {
      errors.push({ field: missing, code: 'credential_missing' });
    }
  }
  const hasCredentials = !!(credentials.id && credentials.secret);
  const stops = [];
  for (const slot of STOP_SLOTS) {
    const result = readStop(source, slot);
    if (result.stop) stops.push(result.stop);
    errors.push(...(result.errors ?? []));
  }
  return {
    language,
    refreshSeconds,
    credentials: hasCredentials ? credentials : null,
    stops,
    errors,
  };
}

/** The key of a stop in the maps and in /data: `stop1`. */
export const stopKey = (stop) => `stop${stop.slot}`;
