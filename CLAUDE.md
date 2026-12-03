# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration**: a Node.js service (Node 22+, ESM,
no build step) that runs in its own sandboxed Docker container and talks to
Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js),
its only runtime dependency. It started from the official JavaScript template.

## Commands

```bash
npm install
npm test                                  # node --test --test-timeout=60000
node --test test/app.test.js              # one file
node --test --test-name-pattern "429"     # tests whose name matches
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
npm run format                            # Prettier, fix in place
npx github:GladysAssistant/integration-store .   # store admission checks
```

The CI (`.github/workflows/ci.yml`) runs `format:check`, `lint` and `test` on
Node 22 and 24, and builds the Docker image: run the three commands before
pushing.

## Architecture

```
index.js                          SDK wiring only: handlers registered before connect()
src/app.js                        VasttrafikApp: rounds, pace (1 s gap), token, pauses, refused credentials, status, trigger
src/vt.js                         one bounded request, strict reading of the token, departures, traffic situations
src/time.js                       RFC 3339 times (always with an offset in the APIs)
src/watch.js                      what a stop sees: its departures, minutes, situations in effect, texts
src/config.js                     strict reading of the configuration (manifest `config_schema`), credentials never echoed
src/devices.js                    one read-only device per stop (id = slot and gid)
src/i18n.js                       every text, English and French
src/store.js                      /data state (last attempt, pauses, refused credential prints, situations seen)
gladys-assistant-integration.json manifest: name, config_schema, actions, scene trigger, image...
docs/en.md, docs/fr.md            user documentation, re-hosted by Gladys (mandatory)
test/                             node --test, fake Gladys of the SDK, virtual clock (test/kit), fixtures
scripts/cover.mjs                 generates cover.png (800x534), plain Node
scripts/mutants.mjs, mutants.json mutation check of the guards (one at a time, memcap)
.github/scripts/release.mjs       release helpers (manifest bump, changelog), tested in test/
```

Västtrafik rules kept by the code: the key, the secret and the token travel in headers only, never in a URL, a log,
/data, the status nor an error; one token kept in memory until it expires (24 h; renewed with less than 30 s left),
token requests 60 s apart at least; a 401 on a token the same API accepted gets one new token and one retry, a
401/403 on a new token is a missing subscription (paused, doubled up to 1 h), never a refusal; refused credentials
(token server 401 or `invalid_client`) are never sent again until they change or the button's retry gets a token
(two salted 8-bit prints in /data); never sooner than the interval (restart, reconnection, unchanged configuration,
Discovery; the button only retries refused credentials); nothing published for a failed or unreadable answer, nor
"no departure" for a stop area Västtrafik never confirmed (404 also means "no traffic soon").
