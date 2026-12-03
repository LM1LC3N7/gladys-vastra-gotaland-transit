// The configuration read strictly: a refused field is named, never echoed;
// the key and the secret are never echoed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, readNumber } from '../src/config.js';
import { configErrors } from '../src/i18n.js';

const ID = 'abcdEFGH1234';
const SECRET = 'zyxw-9876_secret';

test('defaults; the stops in order; credentials trimmed', () => {
  const c = normalizeConfig({
    stop3_gid: ' 9021014008000000 ',
    stop1_gid: '9021014001760000',
    stop1_platforms: 'a, C2, A',
    stop1_lines: '6, grön ;11',
    client_id: ` ${ID} `,
    client_secret: SECRET,
  });
  assert.equal(c.language, 'en');
  assert.equal(c.refreshSeconds, 60);
  assert.deepEqual(c.credentials, { id: ID, secret: SECRET });
  assert.deepEqual(
    c.stops.map((s) => `${s.slot}:${s.gid}`),
    ['1:9021014001760000', '3:9021014008000000'],
  );
  assert.deepEqual(c.stops[0].platforms, ['a', 'C2', 'A']);
  assert.deepEqual(c.stops[0].lines, ['6', 'GRÖN', '11']);
  assert.deepEqual(c.errors, []);
});

test('numbers are plain decimals in range; blank is the default, never 0', () => {
  assert.equal(readNumber(''), null);
  assert.equal(readNumber('  '), null);
  assert.ok(Number.isNaN(readNumber('1e3')));
  assert.ok(Number.isNaN(readNumber('0x10')));
  assert.equal(normalizeConfig({ refresh_seconds: '' }).refreshSeconds, 60);
  assert.equal(normalizeConfig({ refresh_seconds: 30 }).refreshSeconds, 30);
  for (const bad of ['29', '601', '45.5', 'abc', '1e2', '0']) {
    const c = normalizeConfig({ refresh_seconds: bad });
    assert.equal(c.refreshSeconds, 60, bad);
    assert.deepEqual(c.errors, [{ field: 'refresh_seconds', code: 'refresh' }], bad);
  }
});

test('a gid has 16 digits starting with 9021, as a string (a number lost its last digits)', () => {
  for (const bad of [
    '902101400176000',
    '90210140017600000',
    '9022014001760003',
    'abc',
    '9021 0140 0176 0000',
  ]) {
    const c = normalizeConfig({ stop1_gid: bad });
    assert.deepEqual(c.stops, [], bad);
    assert.deepEqual(c.errors, [{ field: 'stop1_gid', code: 'gid_invalid' }], bad);
  }
  assert.deepEqual(normalizeConfig({ stop1_gid: 9021014001760000 }).errors, [
    { field: 'stop1_gid', code: 'gid_invalid' },
  ]);
});

test('platforms, lines and names are bounded; a refused field is named, never echoed', () => {
  const c = normalizeConfig({
    stop1_gid: '9021014001760000',
    stop1_platforms: 'A, B<script>',
    stop2_gid: '9021014008000000',
    stop2_lines: Array.from({ length: 11 }, (_, i) => String(i + 1)).join(','),
    stop3_gid: '9021014003980000',
    stop3_name: 'x'.repeat(61),
    stop4_gid: '9021014004090000',
    stop4_platforms: 'A,B,C,D,E,F,G',
    stop4_lines: 'line\u0000',
  });
  assert.deepEqual(c.stops, []);
  assert.deepEqual(
    c.errors.map((e) => `${e.field}:${e.code}`),
    [
      'stop1_platforms:platforms_invalid',
      'stop2_lines:lines_too_many',
      'stop3_name:name_invalid',
      'stop4_platforms:platforms_too_many',
      'stop4_lines:lines_invalid',
    ],
  );
  const text = JSON.stringify(configErrors(c.errors));
  assert.ok(!text.includes('<script>'));
});

test('the key and the secret go together; a refused one is never echoed', () => {
  const alone = normalizeConfig({ client_id: ID, stop1_gid: '9021014001760000' });
  assert.equal(alone.credentials, null);
  assert.deepEqual(alone.errors, [{ field: 'client_secret', code: 'credential_missing' }]);
  const secretOnly = normalizeConfig({ client_secret: SECRET });
  assert.equal(secretOnly.credentials, null);
  assert.deepEqual(secretOnly.errors, [{ field: 'client_id', code: 'credential_missing' }]);
  for (const bad of [
    'short',
    'has space inside',
    'colon:inside',
    'ctrl\u0007char',
    'x'.repeat(129),
  ]) {
    const c = normalizeConfig({ client_id: bad, client_secret: SECRET });
    assert.equal(c.credentials, null, bad);
    assert.deepEqual(c.errors, [{ field: 'client_id', code: 'credential_invalid' }], bad);
    assert.ok(!JSON.stringify(configErrors(c.errors)).includes(bad));
  }
  assert.deepEqual(normalizeConfig({}).errors, []);
});

test('the language falls back to English', () => {
  assert.equal(normalizeConfig({ language: 'fr' }).language, 'fr');
  assert.equal(normalizeConfig({ language: 'sv' }).language, 'en');
});
