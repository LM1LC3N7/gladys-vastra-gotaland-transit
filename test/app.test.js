// The app on a virtual clock against a scripted Västtrafik: what each stop
// publishes, the traffic situations and their scene trigger, and what it
// never publishes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES } from '../src/constants.js';
import {
  BEGIN,
  D,
  ELEVEN,
  F,
  GID,
  HOME,
  HOUR,
  MINUTE,
  SECOND,
  START,
  createApi,
  defaultWorld,
  departure,
  departuresDoc,
  json,
  published,
  setup,
  situation,
  situationEvents,
  statusEn,
} from './helpers/setup.js';

const S = (key) => F(1, GID, key);

/** A world whose departures and situations come from functions of `now`. */
const world = ({ departures, situations, token } = {}) =>
  createApi((call, api) => {
    const now = api.clock.now();
    if (call.kind === 'departures' && departures) return departures(now, call, api);
    if (call.kind === 'situations' && situations) return situations(now, call, api);
    if (call.kind === 'token' && token) return token(now, call, api);
    return defaultWorld(call, api);
  });

test('first round: token, departures, then situations; texts and counters published', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(
    s.api.calls.map((c) => c.kind),
    ['token', 'departures', 'situations'],
  );
  const [token, dep, sit] = s.api.calls;
  assert.equal(token.init.method, 'POST');
  assert.equal(token.init.body, 'grant_type=client_credentials');
  assert.match(token.auth, /^Basic /);
  assert.equal(dep.auth, 'Bearer eyJ4NXQiOiJaV05sT.test-token-1.c2lnbmF0dXJl');
  assert.equal(dep.init.headers['Accept-Language'], 'en');
  assert.equal(sit.auth, dep.auth);
  // 1 s at least between two requests.
  assert.ok(dep.at - token.at >= SECOND && sit.at - dep.at >= SECOND);
  assert.deepEqual(published(s.fake, S(FEATURES.NEXT)), [
    '6 → Kortedala in 4 min (09:18, platform C)',
  ]);
  assert.deepEqual(published(s.fake, S(FEATURES.SECOND)), [
    '11 → Saltholmen in 11 min (09:25, platform C)',
  ]);
  assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), [2]);
  assert.deepEqual(published(s.fake, S(FEATURES.SUMMARY)), [
    '09:14 · 6 → Kortedala 4 min · 11 → Saltholmen 11 min',
  ]);
  assert.deepEqual(published(s.fake, S(FEATURES.SITUATIONS)), [0]);
  assert.deepEqual(published(s.fake, S(FEATURES.SITUATION_TEXT)), ['No traffic situation']);
  assert.equal(s.fake.connectionStatus.connected, true);
  assert.match(
    statusEn(s.fake),
    /Brunnsparken \(departures\): next in 4 min \(6\), 2 departure\(s\) within 30 min/,
  );
  // The Västtrafik name of the stop reaches Discovery.
  assert.equal(s.fake.discoveredDevices.at(-1).name, 'Brunnsparken (departures)');
});

test('the next rounds come at the interval; the situations every 5 minutes; one token', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(10 * MINUTE);
  assert.equal(s.api.count('departures'), 11);
  assert.equal(s.api.count('situations'), 3);
  assert.equal(s.api.count('token'), 1);
});

test('a departure gone is replaced by its text, never left as a number; 0 is a real count', async (t) => {
  let empty = false;
  const s = await setup({
    api: world({ departures: (now) => departuresDoc(empty ? [] : [departure(now, 3)]) }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  empty = true;
  await s.wait(MINUTE);
  assert.deepEqual(published(s.fake, S(FEATURES.SECOND)), [
    'No following departure (read 09:14)',
    'No following departure (read 09:15)',
  ]);
  assert.equal(published(s.fake, S(FEATURES.NEXT)).at(-1), 'No departure (read 09:15)');
  assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), [1, 0]);
  assert.equal(published(s.fake, S(FEATURES.SUMMARY)).at(-1), '09:15 · No departure');
});

test('late, timetable time, cancelled, partly cancelled, line filter', async (t) => {
  const config = { ...HOME, stop1_lines: '6' };
  const s = await setup({
    config,
    api: world({
      departures: (now) =>
        departuresDoc([
          departure(now, 0.5, { late: 0 }),
          departure(now, 2, { isCancelled: true }),
          departure(now, 5, { line: ELEVEN }),
          departure(now, 7, { late: 3, isPartCancelled: true }),
          departure(now, 40, { realtime: false }),
        ]),
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, S(FEATURES.NEXT)), ['6 → Kortedala now (09:15, platform C)']);
  assert.deepEqual(published(s.fake, S(FEATURES.SECOND)), [
    '6 → Kortedala in 10 min (09:24, platform C, 3 min late, partly cancelled)',
  ]);
  // The cancelled one and line 11 are left out; 40 min is past the 30 min window.
  assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), [2]);
  assert.match(published(s.fake, S(FEATURES.SUMMARY))[0], /^09:14 · 6 → Kortedala 0, 10 min$/);
});

test('French texts in Swedish time (summer time too)', async (t) => {
  const config = { ...HOME, language: 'fr' };
  const s = await setup({ config, start: Date.parse('2026-07-01T06:00:00Z') });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, S(FEATURES.NEXT)), [
    '6 → Kortedala dans 4 min (08:04, quai C)',
  ]);
  assert.deepEqual(published(s.fake, S(FEATURES.SITUATION_TEXT)), ['Aucune perturbation']);
  assert.match(s.fake.connectionStatus.message.fr, /lu 1 juil\., 08 h 00 \(heure de Suède\)/);
});

test('nothing is published for a device the user has not created', async (t) => {
  const s = await setup({ created: false });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.fake.states.length, 0);
  assert.equal(s.api.count('departures'), 1);
});

test('a wrong clock, no Date, an unreadable answer: nothing published, never 0', async (t) => {
  let mode = 'skew';
  const s = await setup({
    api: world({
      departures: (now) => {
        if (mode === 'skew')
          return json(departuresDoc([departure(now, 4)]), { date: now - 20 * MINUTE });
        if (mode === 'nodate') return json(departuresDoc([departure(now, 4)]), { date: null });
        return departuresDoc([departure(now, 4), { plannedTime: 'tomorrow' }]);
      },
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  assert.match(statusEn(s.fake), /differs from the clock of this machine.*\(-20 min\)/);
  mode = 'nodate';
  await s.wait(MINUTE);
  assert.match(statusEn(s.fake), /no usable time/);
  mode = 'unreadable';
  await s.wait(MINUTE);
  assert.match(statusEn(s.fake), /cannot be read/);
  assert.equal(published(s.fake, S(FEATURES.DEPARTURES)).length, 0);
  assert.equal(published(s.fake, S(FEATURES.NEXT)).length, 0);
  assert.equal(s.fake.connectionStatus.connected, false);
});

test('404 on a stop never confirmed: unknown, asked again after 30 min; once confirmed: no departure', async (t) => {
  let notFound = true;
  const s = await setup({
    api: world({
      departures: (now) =>
        notFound
          ? json({ title: 'Not Found' }, { status: 404, date: now })
          : departuresDoc([departure(now, 4)]),
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  assert.match(statusEn(s.fake), /does not know this stop area, or it has no traffic soon/);
  assert.equal(published(s.fake, S(FEATURES.NEXT)).length, 0);
  // The situations still go (the token works).
  assert.equal(s.api.count('situations'), 1);
  await s.wait(29 * MINUTE);
  assert.equal(s.api.count('departures'), 1);
  notFound = false;
  await s.wait(MINUTE);
  assert.equal(s.api.count('departures'), 2);
  assert.equal(s.store.data.confirmed.stop1.length, 32);
  // Confirmed: a 404 ("no planned traffic soon") is a stop without departure.
  notFound = true;
  await s.wait(MINUTE);
  assert.equal(published(s.fake, S(FEATURES.NEXT)).at(-1), 'No departure (read 09:45)');
  assert.equal(published(s.fake, S(FEATURES.DEPARTURES)).at(-1), 0);
});

test('a 400 on one stop (4102 or other) is that stop only; the other stops go on', async (t) => {
  const OTHER = '9021014003980000';
  const config = { ...HOME, stop2_gid: '9021014008000000', stop3_gid: OTHER, stop3_platforms: 'A' };
  const s = await setup({
    config,
    api: world({
      departures: (now, call) =>
        call.path.includes(GID)
          ? json(
              { errorCode: 4102, errorMessage: 'Invalid stop area gid' },
              { status: 400, date: now },
            )
          : call.path.includes(OTHER)
            ? json({ errorCode: 4106, errorMessage: 'Platforms' }, { status: 400, date: now })
            : departuresDoc([departure(now, 4)]),
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(5 * MINUTE);
  const calls = s.api.calls.filter((c) => c.kind === 'departures');
  assert.equal(calls.filter((c) => c.path.includes(GID)).length, 1);
  assert.equal(calls.filter((c) => c.path.includes(OTHER)).length, 1);
  assert.match(statusEn(s.fake), /Västtrafik refused the request \(HTTP 400\)/);
  assert.equal(calls.filter((c) => c.path.includes('9021014008000000')).length, 6);
  assert.equal(published(s.fake, F(2, '9021014008000000', FEATURES.DEPARTURES)).length, 6);
  assert.equal(s.app.pausedFor('departures'), 0);
});

test('the scene trigger: the first read learns, a new situation in effect fires once', async (t) => {
  let list = (now) => [situation(1, now)];
  const s = await setup({ api: world({ situations: (now, call, api) => list(now, call, api) }) });
  t.after(() => s.app.stop());
  // What /data holds when an event leaves.
  const savedAtEvent = [];
  const send = s.gladys.publishSceneEvent.bind(s.gladys);
  s.gladys.publishSceneEvent = (key, data) => {
    savedAtEvent.push(Object.keys(s.store.data?.stops?.stop1?.seen ?? {}));
    return send(key, data);
  };
  await s.begin();
  assert.equal(situationEvents(s.fake).length, 0);
  assert.deepEqual(published(s.fake, S(FEATURES.SITUATIONS)), [1]);
  assert.equal(published(s.fake, S(FEATURES.SITUATION_TEXT))[0], 'Linje 6, synthetic situation 1');
  list = (now) => [
    situation(1, now),
    situation(2, now, { severity: 'severe' }),
    // Not started yet, ended, started 2 days ago: never announced.
    situation(3, now, { startTime: new Date(now + HOUR).toISOString() }),
    situation(4, now, { endTime: new Date(now - MINUTE).toISOString() }),
    situation(5, now, { startTime: new Date(now - 48 * HOUR).toISOString() }),
  ];
  await s.wait(5 * MINUTE);
  const events = situationEvents(s.fake);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].data, {
    device: D(1, GID),
    situation_number: '2001186002',
    severity: 'severe',
    title: 'Linje 6, synthetic situation 2',
    description: 'Närmaste hållplats är Domkyrkan.',
    lines: '6',
  });
  assert.equal(published(s.fake, S(FEATURES.SITUATIONS)).at(-1), 3);
  assert.equal(
    published(s.fake, S(FEATURES.SITUATION_TEXT)).at(-1),
    'Linje 6, synthetic situation 2 (2 more situations)',
  );
  // The number reached /data before the event.
  assert.ok(savedAtEvent[0].includes('2001186002'));
  await s.wait(10 * MINUTE);
  assert.equal(situationEvents(s.fake).length, 1);
});

test('a situation on other lines only is left out when the stop has a line filter', async (t) => {
  const config = { ...HOME, stop1_lines: '11' };
  const s = await setup({
    config,
    api: world({
      situations: (now) => [
        situation(1, now),
        situation(2, now, { affectedLines: [] }),
        situation(3, now, { affectedLines: [{ designation: '11' }] }),
      ],
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, S(FEATURES.SITUATIONS)), [2]);
});

test('a situations failure is spaced out and never holds the departures', async (t) => {
  const s = await setup({
    api: world({ situations: (now) => json({}, { status: 500, date: now }) }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(30 * MINUTE);
  assert.equal(s.api.count('departures'), 31);
  // A 5xx pauses the situations (1 min, 2, 4...) and the reads are spaced out.
  assert.ok(s.api.count('situations') <= 4, `${s.api.count('situations')} reads`);
  assert.match(statusEn(s.fake), /traffic situations: Västtrafik server error \(HTTP 500\)/i);
  assert.equal(s.fake.connectionStatus.connected, true);
});

test('an unreadable situations answer: nothing published, retried 5 min later then doubled', async (t) => {
  const s = await setup({
    api: world({ situations: (now) => [situation(1, now, { startTime: 'yesterday' })] }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(16 * MINUTE);
  // 0, 5, 15 min.
  assert.equal(s.api.count('situations'), 3);
  assert.equal(published(s.fake, S(FEATURES.SITUATIONS)).length, 0);
  assert.match(statusEn(s.fake), /traffic situations: Västtrafik sends items that cannot be read/);
  assert.equal(START > 0 && BEGIN > 0, true);
});
