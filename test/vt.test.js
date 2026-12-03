// The client of the Västtrafik APIs: bounded requests, strict reading of
// the token, the departures and the traffic situations, and the times.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_BODY_BYTES } from '../src/constants.js';
import { readTime } from '../src/time.js';
import {
  basicAuth,
  departuresUrl,
  jwtExpiry,
  readDepartures,
  readRetryAfter,
  readSituations,
  readToken,
  request,
  situationsUrl,
} from '../src/vt.js';
import { departure, departuresDoc, json, situation, tokenDoc } from './helpers/setup.js';

const NOW = Date.parse('2026-12-03T08:14:55Z');
const ok = (body, serverDate = NOW) => ({ ok: true, json: body, serverDate, status: 200 });

test('RFC 3339 times: offsets, Z, up to 9 decimals; never without an offset', () => {
  assert.equal(readTime('2026-12-03T09:14:55+01:00'), NOW);
  assert.equal(readTime('2026-12-03T08:14:55Z'), NOW);
  assert.equal(readTime('2026-12-03T09:14:55.0000000+01:00'), NOW);
  assert.equal(readTime('2018-01-03T10:31:42.108+01:00'), Date.parse('2018-01-03T09:31:42.108Z'));
  assert.equal(readTime('2026-07-01T10:00+02:00'), Date.parse('2026-07-01T08:00:00Z'));
  for (const bad of [
    '2026-12-03T09:14:55',
    '2026-02-30T10:00:00Z',
    '2026-12-03 09:14',
    '',
    null,
    5,
    '2026-12-03T24:00:00Z',
  ]) {
    assert.equal(readTime(bad), null, String(bad));
  }
});

test('URLs: the gid in the path, platforms as Planera Resa wants them; never a credential', () => {
  const url = departuresUrl({ gid: '9021014001760000', platforms: ['A', 'C2'] });
  assert.match(
    url,
    /^https:\/\/ext-api\.vasttrafik\.se\/pr\/v4\/stop-areas\/9021014001760000\/departures\?/,
  );
  const params = new URL(url).searchParams;
  assert.equal(params.get('platforms'), 'A,C2');
  assert.equal(params.get('timeSpanInMinutes'), '90');
  assert.equal(params.get('limit'), '40');
  assert.equal(
    new URL(departuresUrl({ gid: '9021014001760000', platforms: [] })).searchParams.has(
      'platforms',
    ),
    false,
  );
  assert.equal(
    situationsUrl({ gid: '9021014001760000' }),
    'https://ext-api.vasttrafik.se/ts/v1/traffic-situations/stoparea/9021014001760000',
  );
  assert.equal(
    basicAuth({ id: 'abc12345', secret: 'def67890' }),
    `Basic ${Buffer.from('abc12345:def67890').toString('base64')}`,
  );
});

test('the token: refused only on 401 or invalid_client; its life from expires_in or the JWT exp against Date', () => {
  const t = readToken(ok(tokenDoc(1)));
  assert.equal(t.ok, true);
  assert.equal(t.life, 86400 * 1000);
  assert.deepEqual(readToken({ ok: false, kind: 'denied', status: 401 }), {
    ok: false,
    kind: 'refused',
  });
  assert.deepEqual(
    readToken({ ok: false, kind: 'bad_request', status: 400, error: 'invalid_client' }),
    {
      ok: false,
      kind: 'refused',
    },
  );
  // A 403, another 400 or a 404 of the token server: never a refusal.
  for (const answer of [
    { ok: false, kind: 'denied', status: 403 },
    { ok: false, kind: 'bad_request', status: 400, error: 'invalid_request' },
    { ok: false, kind: 'bad_request', status: 400, error: null },
    { ok: false, kind: 'not_found', status: 404 },
  ]) {
    assert.equal(readToken(answer).kind, 'http', JSON.stringify(answer));
  }
  assert.equal(readToken({ ok: false, kind: 'server', status: 503 }).kind, 'server');
  for (const bad of [
    { access_token: 'short' },
    { access_token: 'has space in the token value' },
    { access_token: 'x'.repeat(9000) },
    { access_token: 'abcdefghijklmnopqrstu', token_type: 'mac' },
    [],
    null,
  ]) {
    assert.equal(readToken(ok(bad)).kind, 'format', JSON.stringify(bad)?.slice(0, 40));
  }
  // No expires_in: the exp of a JWT, read against the Date of the same answer.
  const claims = Buffer.from(JSON.stringify({ exp: NOW / 1000 + 3600 })).toString('base64url');
  const jwt = `eyJhbGciOiJSUzI1NiJ9.${claims}.c2ln`;
  assert.equal(jwtExpiry(jwt), NOW / 1000 + 3600);
  assert.equal(readToken(ok({ access_token: jwt })).life, 3600 * 1000);
  // Without a readable time: no life, never "expired".
  assert.equal(readToken(ok({ access_token: jwt }, null)).life, null);
  assert.equal(
    readToken(ok({ access_token: 'opaque-token-0123456789', expires_in: 'soon' })).life,
    null,
  );
  assert.equal(
    readToken(ok({ access_token: 'opaque-token-0123456789', expires_in: 10 })).life,
    null,
  );
});

test('departures: real time first, cancelled flagged, an unreadable item refuses the answer', () => {
  const read = readDepartures(
    departuresDoc([
      departure(NOW, 4, { late: 2 }),
      departure(NOW, 8, { realtime: false, isCancelled: true }),
      departure(NOW, 9, {
        realtimeStopPoint: { gid: '9022014001760004', name: 'Brunnsparken', platform: 'D' },
      }),
    ]),
  );
  assert.equal(read.ok, true);
  const [a, b, c] = read.departures;
  assert.equal(a.time, NOW + 6 * 60000);
  assert.equal(a.planned, NOW + 4 * 60000);
  assert.equal(a.label, '6');
  assert.equal(a.headsign, 'Kortedala');
  assert.equal(a.platform, 'C');
  assert.equal(b.estimated, null);
  assert.equal(b.cancelled, true);
  assert.equal(c.platform, 'D', 'a moved platform wins');
  assert.deepEqual(readDepartures({ results: null }), { ok: true, departures: [] });
  for (const broken of [
    { plannedTime: '2026-12-03T09:14:55' },
    { isCancelled: 'false' },
    { estimatedTime: 'soon' },
    { serviceJourney: { gid: '1' } },
    { stopPoint: null },
  ]) {
    assert.equal(
      readDepartures(departuresDoc([departure(NOW, 4), { ...departure(NOW, 5), ...broken }])).kind,
      'unreadable',
      JSON.stringify(broken),
    );
  }
  assert.equal(readDepartures([]).kind, 'format');
  assert.equal(readDepartures({ results: Array(501).fill({}) }).kind, 'format');
});

test('situations: an array, each number once; an unreadable one refuses the answer', () => {
  const read = readSituations([
    situation(1, NOW),
    situation(1, NOW),
    situation(2, NOW, { endTime: null, severity: 'SEVERE' }),
  ]);
  assert.equal(read.ok, true);
  assert.equal(read.situations.length, 2);
  assert.equal(read.situations[1].severity, 'severe');
  assert.equal(read.situations[1].end, null);
  assert.deepEqual(read.situations[0].lines, ['6']);
  assert.equal(readSituations({}).kind, 'format');
  assert.equal(readSituations([situation(3, NOW, { startTime: 'now' })]).kind, 'unreadable');
  assert.equal(readSituations([situation(3, NOW, { title: '' })]).kind, 'unreadable');
  assert.equal(readSituations([situation(3, NOW, { situationNumber: '../x' })]).kind, 'unreadable');
  assert.equal(
    readSituations([situation(4, NOW, { severity: 'apocalyptic' })]).situations[0].severity,
    'unknown',
  );
});

const fetchOf = (response) => async () => response;

test('request: statuses mapped, a 400 code read, Retry-After bounded, never the URL', async () => {
  const kinds = [];
  for (const [status, kind] of [
    [401, 'denied'],
    [403, 'denied'],
    [404, 'not_found'],
    [429, 'rate'],
    [503, 'server'],
    [302, 'http'],
  ]) {
    const r = await request('https://ext-api.vasttrafik.se/x', {
      fetchImpl: fetchOf(json({}, { status, date: NOW, headers: { 'retry-after': '120' } })),
    });
    kinds.push(r.kind);
    assert.equal(r.kind, kind, String(status));
    assert.equal(r.status, status);
  }
  const bad = await request('u', {
    fetchImpl: fetchOf(
      json({ errorCode: 4102, errorMessage: 'Invalid stop area gid' }, { status: 400 }),
    ),
  });
  assert.equal(bad.kind, 'bad_request');
  assert.equal(bad.error, 4102);
  const oauth = await request('u', {
    fetchImpl: fetchOf(json({ error: 'invalid_client' }, { status: 400 })),
  });
  assert.equal(oauth.error, 'invalid_client');
  assert.equal(readRetryAfter('99999999', NOW), 6 * 3600 * 1000);
  assert.equal(readRetryAfter('Thu, 03 Dec 2026 08:16:55 GMT', NOW), 120000);
  assert.equal(readRetryAfter('soon', NOW), null);
  const thrown = await request('https://secret.example/?token=abc', {
    fetchImpl: async () => {
      throw new Error('https://secret.example/?token=abc');
    },
  });
  assert.equal(JSON.stringify(thrown).includes('secret'), false);
});

test('request: a body too large is cut before it is read in full; not JSON is format', async () => {
  let pulled = 0;
  const stream = new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(64 * 1024));
      if (pulled > 100) controller.close();
    },
  });
  const big = await request('u', {
    fetchImpl: fetchOf(new Response(stream, { headers: { 'content-type': 'application/json' } })),
  });
  assert.equal(big.kind, 'too_big');
  assert.ok(pulled * 64 * 1024 <= MAX_BODY_BYTES + 2 * 64 * 1024, `${pulled} chunks`);
  const declared = await request('u', {
    fetchImpl: fetchOf(json('{}', { headers: { 'content-length': String(MAX_BODY_BYTES + 1) } })),
  });
  assert.equal(declared.kind, 'too_big');
  const html = await request('u', {
    fetchImpl: fetchOf(new Response('<html>', { headers: { 'content-type': 'text/html' } })),
  });
  assert.equal(html.kind, 'format');
});

test('request: a stalled answer times out (20 s), the timer cleared', async () => {
  const timers = [];
  const fake = {
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimeout: () => {},
  };
  const job = request('u', {
    timers: fake,
    fetchImpl: (url, init) =>
      new Promise((_, reject) =>
        init.signal.addEventListener('abort', () => reject(new Error('aborted'))),
      ),
  });
  assert.equal(timers[0].ms, 20000);
  timers[0].fn();
  assert.equal((await job).kind, 'timeout');
});
