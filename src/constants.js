// -----------------------------------------------------------------------------
// The fixed values of the integration: the two APIs of the Västtrafik
// developer portal (Planera Resa v4, Traffic Situations v1) and their token
// server, the pace, the bounds of what is read, and the keys shared with the
// manifest.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

/** The version of the package (the release bumps it): the User-Agent follows. */
export const VERSION = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;

/** OAuth 2 token server (client credentials), as the portal's guide gives it. */
export const TOKEN_URL = 'https://ext-api.vasttrafik.se/token';
/** Planera Resa v4 (server of its OpenAPI definition). */
export const PR_URL = 'https://ext-api.vasttrafik.se/pr/v4';
/** Traffic Situations v1 (host and basePath of its Swagger definition). */
export const TS_URL = 'https://ext-api.vasttrafik.se/ts/v1';

/** An honest User-Agent naming the integration, never a browser's. */
export const USER_AGENT = `gladys-vastra-gotaland-transit/${VERSION} (+https://github.com/LM1LC3N7/gladys-vastra-gotaland-transit)`;

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** One request at a time, 1 s at least between the starts of two (any host). */
export const REQUEST_GAP = SECOND;
/**
 * One request never lasts longer (connection, answer and body). Planera Resa
 * retries its own sources: the docs ask to wait for its answer, never to cut
 * it and ask again; 20 s leaves it room.
 */
export const REQUEST_TIMEOUT = 20 * SECOND;
/** A body larger than this is cut before it is read in full (memory bound). */
export const MAX_BODY_BYTES = 1024 * 1024;
/** Items read per answer at most; a longer list is refused (never cut). */
export const MAX_ITEMS = 500;

/** The read interval of the departures, in seconds (config `refresh_seconds`). */
export const REFRESH_DEFAULT = 60;
export const REFRESH_MIN = 30;
export const REFRESH_MAX = 600;

/** What is asked of Planera Resa per stop: 90 minutes ahead, 40 departures at most. */
export const TIME_SPAN_MINUTES = 90;
export const DEPARTURES_LIMIT = 40;
export const PER_LINE_AND_DIRECTION = 4;

/** The traffic situations are read every 5 minutes (a round within 5 s of it counts). */
export const SITUATIONS_INTERVAL = 5 * MINUTE;
export const SITUATIONS_SLACK = 5 * SECOND;
/** A failed situations read is retried later, doubled, bounded. */
export const SITUATIONS_RETRY_MAX = HOUR;
/** A stop area Västtrafik does not know (or without traffic) is asked again after this. */
export const MISSING_RETRY = 30 * MINUTE;

/** Pauses after a 429 and a server error, doubled each time, bounded. */
export const PAUSE_429_FIRST = 2 * MINUTE;
export const PAUSE_5XX_FIRST = MINUTE;
export const PAUSE_MIN = MINUTE;
export const PAUSE_MAX = 6 * HOUR;
/** A 401/403 that is not a refusal (subscription missing): spaced, doubled, 1 h at most. */
export const DENIED_FIRST = 2 * MINUTE;
export const DENIED_MAX = HOUR;

/**
 * Tokens: one request at a time; two token requests are 60 s apart at least
 * (a token lasts 24 h; the portal asks never to ask a new one before the
 * current one has expired). A token is renewed when less than 30 s of it is
 * left, or after a 401 on a token that was accepted before.
 */
export const TOKEN_GAP = MINUTE;
export const TOKEN_EARLY = 30 * SECOND;
/** `expires_in` believed between 1 min and 7 days. */
export const TOKEN_LIFE_MIN = 60;
export const TOKEN_LIFE_MAX = 7 * 24 * 3600;
export const TOKEN_MAX_CHARS = 8192;

/** `getConfig()` failing on a connection: retried forever, spaced out. */
export const CONFIG_RETRY_FIRST = 5 * SECOND;
export const CONFIG_RETRY_MAX = 5 * MINUTE;

/**
 * A server `Date` further than this from the local clock is not believed: the
 * local clock is wrong, or the answer is an old copy. Nothing is published.
 */
export const CLOCK_SKEW = 5 * MINUTE;
/** Departures counted on the counter: within this window. */
export const WINDOW_MINUTES = 30;
/** A departure further than this is ignored (an absurd time). */
export const HORIZON = 3 * HOUR;
/** A departure up to this much in the past is "now" (0 min). */
export const LEAVING_GRACE = MINUTE;

/** Situation numbers remembered per stop (scene trigger), and for how long. */
export const SEEN_MAX = 500;
export const SEEN_KEEP = 7 * DAY;
/** Scene events fired per stop and per read, at most. */
export const SCENE_EVENTS_PER_READ = 10;
/** A situation is announced when it started within this before the read. */
export const FRESH_SITUATION = DAY;

/** Watched stop areas (one Gladys device each). */
export const STOP_SLOTS = [1, 2, 3, 4];
export const LINES_MAX = 10;
export const PLATFORMS_MAX = 6;
export const NAME_MAX = 60;
/** The 16-digit gid of a stop area (`9021014001760000`, Brunnsparken). */
export const STOP_AREA_GID = /^9021\d{12}$/;
/** A line as shown to travellers ("6", "GRÖN", "X4", "Västtågen"). */
export const LINE_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} -]{0,19}$/u;
/** A platform name ("A", "C2", "12"). */
export const PLATFORM_PATTERN = /^[A-Za-z0-9]{1,4}$/;
/** The client identifier and the secret of a portal application (never echoed). */
export const CREDENTIAL_PATTERN = /^[A-Za-z0-9._~+/=-]{8,128}$/;

/** Counters are bounded. */
export const COUNT_MAX = MAX_ITEMS;
/** The texts published on the device, in characters. */
export const SUMMARY_MAX = 600;
export const SITUATION_TEXT_MAX = 600;
/** The texts handed to a scene (the core accepts 1000 characters). */
export const SCENE_TEXT_MAX = 900;

export const FEATURES = Object.freeze({
  NEXT: 'next',
  SECOND: 'second',
  DEPARTURES: 'departures',
  SUMMARY: 'summary',
  SITUATIONS: 'situations',
  SITUATION_TEXT: 'situation_text',
});

export const ACTIONS = Object.freeze({ TEST: 'test' });
export const SCENE_TRIGGER = 'new_situation';

/** The time zone of Västra Götaland: the times shown to the user. */
export const TIME_ZONE = 'Europe/Stockholm';

export const STATE_FILE = '/data/vasttrafik-state.json';
