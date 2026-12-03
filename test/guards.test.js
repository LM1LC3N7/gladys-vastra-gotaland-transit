// The guards toward Västtrafik: one token kept until it expires, never a
// renewal storm, refused credentials never sent again on their own, 401/403
// of an API never a refusal, the pauses, the restart pace, and the secrets.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { FEATURES } from '../src/constants.js';
import { createMemoryStore } from '../src/store.js';
import {
  BEGIN,
  CLIENT_ID,
  CLIENT_SECRET,
  F,
  GID,
  HOME,
  HOUR,
  MINUTE,
  SECOND,
  START,
  createApi,
  defaultWorld,
  json,
  published,
  setup,
  statusEn,
  tokenDoc,
} from './helpers/setup.js';

const S = (key) => F(1, GID, key);
const SALT = '0123456789abcdef0123456789abcdef';

const world = (overrides) =>
  createApi((call, api) => {
    const fn = overrides[call.kind];
    const answer = fn ? fn(api.clock.now(), call, api) : undefined;
    return answer === undefined ? defaultWorld(call, api) : answer;
  });

const print = (label, id, secret, salt = SALT) =>
  createHash('sha256')
    .update(`${salt}\u0000${label}\u0000${id}\u0000${secret}`)
    .digest('hex')
    .slice(0, 2);

test('one token, kept until it expires; renewed then, never more than once a minute', async (t) => {
  const s = await setup({
    api: world({ token: (now, call, api) => tokenDoc(api.count('token'), { expires_in: 3600 }) }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(3 * HOUR);
  // 3 h with a 1 h token: renewed when less than 30 s was left.
  assert.equal(s.api.count('token'), 4);
  const tokens = s.api.calls.filter((c) => c.kind === 'token');
  for (let i = 1; i < tokens.length; i += 1) {
    assert.ok(tokens[i].at - tokens[i - 1].at >= HOUR - MINUTE, 'no early renewal');
    // Renewed at the first use with less than 30 s left (rounds 60 s apart).
    assert.ok(tokens[i].at - tokens[i - 1].at <= HOUR + 5 * SECOND, 'never used expired');
  }
  // Every API call carries the token of its time.
  const deps = s.api.calls.filter((c) => c.kind === 'departures');
  assert.ok(deps.every((c) => /^Bearer eyJ/.test(c.auth)));
  assert.equal(new Set(deps.map((c) => c.auth)).size, 4);
});

test('a token is renewed before it expires, never used in its last 30 s', async (t) => {
  const s = await setup({
    api: world({ token: (now, call, api) => tokenDoc(api.count('token'), { expires_in: 80 }) }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(MINUTE);
  // The round at 60 s: 20 s of the token left, a new one first.
  const deps = s.api.calls.filter((c) => c.kind === 'departures');
  assert.equal(deps.length, 2);
  assert.notEqual(deps[0].auth, deps[1].auth);
  assert.equal(s.api.count('token'), 2);
});

test('a token without a readable life is used until a 401, then one new token', async (t) => {
  let revoked = false;
  const s = await setup({
    api: world({
      token: (now, call, api) => ({ access_token: `opaque-token-number-${api.count('token')}` }),
      departures: (now, call) =>
        revoked && call.auth === 'Bearer opaque-token-number-1'
          ? json({}, { status: 401, date: now })
          : undefined,
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(2 * HOUR);
  assert.equal(s.api.count('token'), 1, 'never "expired" without a time');
  revoked = true;
  await s.wait(MINUTE);
  assert.equal(s.api.count('token'), 2);
  // The departures read was retried once with the new token, and published.
  const last = s.api.calls.filter((c) => c.kind === 'departures').slice(-2);
  assert.deepEqual(
    last.map((c) => c.auth),
    ['Bearer opaque-token-number-1', 'Bearer opaque-token-number-2'],
  );
  assert.equal(published(s.fake, S(FEATURES.DEPARTURES)).length, 122);
});

test('a 401 on a new token is a missing subscription: paused, doubled up to 1 h, never a renewal loop nor a refusal', async (t) => {
  const s = await setup({
    api: world({ departures: (now) => json({}, { status: 401, date: now }) }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(3 * HOUR);
  assert.equal(s.api.count('token'), 1);
  // 2, 4, 8, 16, 32, 60, 60... minutes.
  const n = s.api.count('departures');
  assert.ok(n >= 6 && n <= 9, `${n} departures requests`);
  assert.match(statusEn(s.fake), /subscribes to "Planera Resa v4"/);
  assert.equal(s.store.data.refused, null);
  assert.doesNotMatch(statusEn(s.fake), /refused the key and secret/);
});

test('a 401 or 403 of the traffic situations never stops the departures nor refuses anything', async (t) => {
  const s = await setup({
    api: world({ situations: (now) => json({}, { status: 403, date: now }) }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(HOUR);
  assert.equal(s.api.count('departures'), 61);
  assert.equal(s.api.count('token'), 1);
  assert.ok(s.api.count('situations') <= 5, `${s.api.count('situations')} reads`);
  assert.match(statusEn(s.fake), /subscribe the application to "Traffic Situations"/);
  assert.equal(s.store.data.refused, null);
  assert.equal(s.fake.connectionStatus.connected, true);
});

test('refused credentials: never sent again on their own; prints in /data, never the credentials', async (t) => {
  const store = createMemoryStore();
  const s = await setup({
    store,
    api: world({ token: (now) => json({ error: 'invalid_client' }, { status: 401, date: now }) }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(2 * HOUR);
  assert.equal(s.api.count('token'), 1);
  assert.equal(s.api.count('departures'), 0);
  assert.equal(s.api.count('situations'), 0);
  assert.match(statusEn(s.fake), /Västtrafik refused the key and secret/);
  assert.match(store.data.refused.a, /^[0-9a-f]{2}$/);
  assert.match(store.data.refused.b, /^[0-9a-f]{2}$/);
  const text = JSON.stringify(store.data);
  assert.ok(!text.includes(CLIENT_ID) && !text.includes(CLIENT_SECRET));
  // A restart keeps the refusal.
  const again = await setup({ store, api: s.api });
  t.after(() => again.app.stop());
  await again.begin();
  await again.wait(HOUR);
  assert.equal(s.api.count('token'), 1);
});

test('the button retries refused credentials once, 30 s apart; a token lifts the refusal', async (t) => {
  let refuse = true;
  const s = await setup({
    api: world({
      token: (now) => (refuse ? json({}, { status: 401, date: now }) : undefined),
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  await s.app.testConnection();
  assert.equal(s.api.count('token'), 1, 'not within 30 s of the previous token request');
  await s.wait(30 * SECOND);
  await s.app.testConnection();
  assert.equal(s.api.count('token'), 2);
  refuse = false;
  await s.wait(30 * SECOND);
  const message = await s.app.testConnection();
  assert.equal(s.api.count('token'), 3);
  assert.equal(s.store.data.refused, null);
  assert.doesNotMatch(message.en, /refused the key/);
  await s.wait(MINUTE);
  assert.ok(s.api.count('departures') >= 1);
  assert.equal(s.api.count('token'), 3, 'the token of the button serves the rounds');
});

test('a 403 or another 400 of the token server is no refusal: paused, then asked again', async (t) => {
  let status = 403;
  const s = await setup({
    api: world({
      token: (now) =>
        status === 403
          ? json({}, { status: 403, date: now })
          : status === 400
            ? json({ error: 'invalid_request' }, { status: 400, date: now })
            : undefined,
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  assert.match(
    statusEn(s.fake),
    /Access token: Unexpected answer from Västtrafik \(HTTP 403\); paused until/,
  );
  assert.equal(s.store.data.refused, null);
  await s.wait(2 * MINUTE);
  assert.equal(s.api.count('token'), 2);
  status = 400;
  await s.wait(3 * MINUTE);
  assert.equal(s.store.data.refused, null);
  status = 200;
  await s.wait(10 * MINUTE);
  assert.ok(s.api.count('departures') >= 1);
  assert.doesNotMatch(statusEn(s.fake), /Access token:/);
});

test('a token server that does not answer: asked again a minute later at the soonest', async (t) => {
  const s = await setup({ api: world({ token: () => 'network' }) });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(10 * MINUTE);
  assert.ok(s.api.count('token') <= 11, `${s.api.count('token')} token requests`);
  const tokens = s.api.calls.filter((c) => c.kind === 'token');
  for (let i = 1; i < tokens.length; i += 1) assert.ok(tokens[i].at - tokens[i - 1].at >= MINUTE);
  assert.equal(s.api.count('departures'), 0);
  assert.match(statusEn(s.fake), /Västtrafik could not be reached/);
});

test('in the process, other credentials are always tried, even with the same prints', async (t) => {
  const store = createMemoryStore({ salt: SALT });
  const s = await setup({
    store,
    api: world({
      token: (now, call) =>
        call.auth === `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`
          ? json({}, { status: 401, date: now })
          : undefined,
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('departures'), 0);
  // A secret whose two prints coincide with the refused one's (1 in 65,536).
  const target = [print('a', CLIENT_ID, CLIENT_SECRET), print('b', CLIENT_ID, CLIENT_SECRET)];
  let secret = null;
  for (let i = 0; i < 2_000_000 && !secret; i += 1) {
    const candidate = `OtherSecret${i}`;
    if (
      print('a', CLIENT_ID, candidate) === target[0] &&
      print('b', CLIENT_ID, candidate) === target[1]
    ) {
      secret = candidate;
    }
  }
  assert.ok(secret, 'a coinciding secret');
  assert.deepEqual(store.data.refused, { a: target[0], b: target[1] });
  await s.app.start({ ...HOME, client_secret: secret });
  await s.wait(2 * MINUTE);
  assert.equal(s.api.count('token'), 2);
  assert.ok(s.api.count('departures') >= 1);
  assert.equal(store.data.refused, null);
});

test('after a restart, credentials sharing only one print of the refused ones are tried', async (t) => {
  let secret = null;
  for (let i = 0; !secret; i += 1) {
    const candidate = `OtherSecret${i}`;
    if (
      print('a', CLIENT_ID, candidate) === print('a', CLIENT_ID, CLIENT_SECRET) &&
      print('b', CLIENT_ID, candidate) !== print('b', CLIENT_ID, CLIENT_SECRET)
    ) {
      secret = candidate;
    }
  }
  const store = createMemoryStore({
    salt: SALT,
    lastAttemptAt: START - HOUR,
    refused: { a: print('a', CLIENT_ID, CLIENT_SECRET), b: print('b', CLIENT_ID, CLIENT_SECRET) },
  });
  const config = { ...HOME, client_secret: secret };
  const s = await setup({ store, config });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('token'), 1);
  assert.equal(store.data.refused, null);
  // The refused pair itself stays refused after a restart.
  const store2 = createMemoryStore({
    salt: SALT,
    lastAttemptAt: START - HOUR,
    refused: { a: print('a', CLIENT_ID, CLIENT_SECRET), b: print('b', CLIENT_ID, CLIENT_SECRET) },
  });
  const s2 = await setup({ store: store2 });
  t.after(() => s2.app.stop());
  await s2.begin();
  await s2.wait(HOUR);
  assert.equal(s2.api.count('token'), 0);
});

test('a 429 pauses that service only, with Retry-After, kept in /data; a restart keeps it', async (t) => {
  const store = createMemoryStore();
  const s = await setup({
    store,
    api: world({
      departures: (now) => json({}, { status: 429, date: now, headers: { 'retry-after': '900' } }),
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(10 * MINUTE);
  assert.equal(s.api.count('departures'), 1);
  assert.equal(s.api.count('situations'), 3, 'the situations go on');
  assert.equal(store.data.pause.departures.kind, 'rate');
  assert.match(statusEn(s.fake), /Departures: Västtrafik asked to slow down \(429\); paused until/);
  await s.app.stop();
  const again = await setup({ store, api: createApi(), start: START + 10 * MINUTE });
  t.after(() => again.app.stop());
  await again.begin();
  await again.wait(4 * MINUTE);
  assert.equal(again.api.count('departures'), 0);
  await again.wait(2 * MINUTE);
  assert.equal(again.api.count('departures'), 1);
});

test('a pause is never longer than 6 h; one in /data longer than 12 h is not believed', async (t) => {
  const store = createMemoryStore({
    lastAttemptAt: START - HOUR,
    pause: { departures: { until: START + 13 * HOUR, kind: 'rate', level429: 30 } },
  });
  const s = await setup({
    store,
    api: world({
      departures: (now) =>
        json({}, { status: 429, date: now, headers: { 'retry-after': '999999' } }),
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('departures'), 1);
  assert.ok(store.data.pause.departures.until - s.clock.now() <= 6 * HOUR + SECOND);
});

test('a restart never reads sooner than the interval; /data future or unreadable waits 30 s', async (t) => {
  const store = createMemoryStore({ lastAttemptAt: START - 20 * SECOND });
  const s = await setup({ store, config: { ...HOME, refresh_seconds: '120' } });
  t.after(() => s.app.stop());
  await s.app.start(s.gladys.config);
  await s.wait(99 * SECOND);
  assert.equal(s.api.count('departures'), 0);
  await s.wait(3 * SECOND);
  assert.equal(s.api.count('departures'), 1);
  for (const st of [
    createMemoryStore({ lastAttemptAt: START + HOUR }),
    createMemoryStore(undefined, { status: 'unreadable' }),
  ]) {
    const r = await setup({ store: st });
    t.after(() => r.app.stop());
    await r.app.start(HOME);
    await r.wait(29 * SECOND);
    assert.equal(r.api.count('departures'), 0);
    // The token first, then the departures 1 s later.
    await r.wait(4 * SECOND);
    assert.equal(r.api.count('departures'), 1);
  }
});

test('an unreadable /data is never overwritten, read again every 10 s, then merged', async (t) => {
  const store = createMemoryStore(undefined, { status: 'unreadable' });
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.app.start(HOME);
  await s.wait(BEGIN + 30 * SECOND);
  assert.equal(store.saves, 0);
  assert.match(statusEn(s.fake), /unreadable: left untouched/);
  let loads = 0;
  const load = store.load.bind(store);
  store.load = () => {
    loads += 1;
    return load();
  };
  await s.wait(30 * SECOND);
  assert.ok(loads >= 2 && loads <= 4, `${loads} reads`);
  // Readable again: merged and written.
  store.load = () => ({ status: 'ok', data: { salt: SALT } });
  await s.wait(11 * SECOND);
  assert.ok(store.saves >= 1);
  assert.equal(store.data.salt, SALT);
  assert.ok(store.data.lastAttemptAt > START);
});

test('the credentials and the token never reach the logs, /data, the status nor Gladys', async (t) => {
  const api = world({
    departures: (now, call, a) =>
      a.count('departures') === 2 ? json({}, { status: 401, date: now }) : undefined,
  });
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(10 * MINUTE);
  await s.app.testConnection();
  const token = 'test-token-';
  const basic = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
  const everything = JSON.stringify([
    s.lines,
    s.store.data,
    s.fake.connectionStatus,
    s.fake.states,
    s.fake.discoveredDevices,
    s.fake.sceneEvents,
  ]);
  for (const secret of [CLIENT_ID, CLIENT_SECRET, token, basic]) {
    assert.ok(!everything.includes(secret), secret);
  }
});

test('no credentials: the stops say so, nothing is sent', async (t) => {
  const config = { stop1_gid: GID };
  const s = await setup({ config });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(10 * MINUTE);
  assert.equal(s.api.calls.length, 0);
  assert.match(statusEn(s.fake), /No key and secret of the Västtrafik portal/);
});

test('a round that fails still arms the next one', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  const read = s.app.readAllDepartures.bind(s.app);
  let boom = true;
  s.app.readAllDepartures = async (gen) => {
    if (boom) {
      boom = false;
      throw new Error('boom');
    }
    return read(gen);
  };
  await s.wait(2 * MINUTE);
  assert.equal(s.api.count('departures'), 2);
});
