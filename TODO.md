# TODO

## Before announcing

- [ ] Try it with a real key and secret (free portal account): the answers were only simulated from the official
      definitions.
- [ ] Install it on a real Gladys 5.3+ and add a stop: device creation, texts, the scene trigger.
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Store metadata kept out of the manifest (no `keywords`): Göteborg, Gothenburg, Västra Götaland, Västtrafik,
      tram, bus, departures, Sweden.
- [ ] Name to confirm by Louis (question 3 of the lot 26 proposal): see "Name" below.

## To confirm with a real key

- [ ] The token answer: `expires_in` 86400 as the guide shows; whether a second token request while one is valid
      returns the same token (WSO2 usually does) or a new one.
- [ ] The token server's refusal: 401 with `{"error":"invalid_client"}` assumed (RFC 6749); a 400
      `invalid_client` is read the same way. A 403 or another 400 is not taken as a refusal.
- [ ] The answer of Planera Resa and Traffic Situations without the subscription: 401 or 403 assumed (the guide:
      "If you do not have a valid access token, your requests will receive HTTP status 401").
- [ ] Traffic Situations for an unknown stop area gid: 400, 404 or an empty list? (400 and 404 are failures of
      that stop's situations read, retried 5 min later then doubled.)
- [ ] The `Date` header on every answer (needed: without it nothing is published).
- [ ] Whether `estimatedOtherwisePlannedTime` can differ from `estimatedTime ?? plannedTime` (it is not read).
- [ ] The language of `title`/`description` of Traffic Situations (no `Accept-Language` support documented:
      Swedish assumed).

## Decisions

- **Version 0.1.0** set by hand in package.json, package-lock.json, the manifest and its `docker_image`
  (milestone 1). The manifest test checks semver and the equalities, never a fixed version.
- **SDK `^0.16.1`**, the latest published (npm registry `dist-tags.latest`, 2026-12-03): already in the template.
- **Name**: "Västra Götaland Transit" (the store validator allows 30 characters: "(unofficial)" does not fit; the
  description opens with "Unofficial.", as gladys-chicago-transit). The portal terms (read 2026-12-03) say: "You do not without
  special permission have the right to use Västtrafik's brand and logo to advertise that you use Västtrafik's
  APIs". So no Västtrafik in the name, no logo, no Västtrafik colors on the cover; the description and the docs
  say factually where the data comes from ("open data from Västtrafik", CC0 1.0). The brief's
  "Västra Götaland Transit (Västtrafik data, unofficial)" was not used for that reason (Louis may decide
  otherwise, or ask Västtrafik by e-mail as the terms offer).
- **Attribution**: none required (CC0 1.0); the source is still named in the docs and the notices.
- **Quotas**: no numeric quota is published (portal, both API definitions, api-pr-docs). The terms ask to keep
  the use to what is needed: interval 30-600 s (60 by default), one departures request per stop and per read,
  situations every 5 min per stop, one request at a time, 1 s apart. The docs of Planera Resa ask to wait for an
  answer rather than cancel and resend: request timeout 20 s, no automatic resend.
- **Token**: memory only (never in /data: a secret). The guide says "Do not request a new token before the
  current one has expired": renewed with less than 30 s left (so that no request carries an expired token), and
  60 s at least between two token requests (30 s for the button). Without a readable life (`expires_in`, else the
  JWT `exp` against the answer's `Date`), the token is used until a 401, never taken as expired.
- **401 of an API**: one new token and one retry only when the same API accepted this token before (an expired
  or revoked token); a 401/403 on a new token is a missing subscription: the service is paused 2 min doubled up
  to 1 h, the credentials are not refused. A subscription added later is seen with the next token (24 h) or a
  restart (the token is not kept in /data).
- **Refused credentials**: two salted 8-bit prints with different labels (`a`, `b`) in /data; in the process,
  any change of the key or secret lifts the refusal even when the prints coincide (test with a fixed salt);
  after a restart, a pair sharing one print only is tried (test); 1 pair in 65,536 shares both (accepted).
- **404 of the departures** ("stop area not found, or no planned traffic in the imminent future"): "no
  departure" only for a gid that got a 200 before (salted fingerprint in /data); otherwise "unknown or no
  traffic soon", asked again in 30 min. A 400 (4102 invalid gid, or another code) holds that stop only.
- **Cancelled departures** are left out of the texts and the counter; partly cancelled ones are kept and marked.
- **Times**: Planera Resa sends RFC 3339 with an offset; the minutes are counted against the answer's `Date`
  (never the local clock), which must be within 5 min of the local clock. Times shown in Europe/Stockholm.
- **Situations in effect**: started and not ended at the answer's `Date`; with a line filter, a situation naming
  only other lines is left out (one naming no line is kept).
- **Scene trigger**: new situation number at a stop, in effect, started within 24 h; the first read only
  learns; 10 events per stop and per read at most; numbers in /data before the events leave.
- **Platforms** are filtered by Planera Resa (`platforms`, case sensitive as its docs say); lines by the module
  (`shortName` or `designation`, case-insensitive in Swedish).
- **Not done in 0.1.0**: stop search by name in the configuration (the gid is asked), arrivals, vehicle
  positions, occupancy, Commuter Parkings and Geography APIs.
- **Mutation**: see `scripts/mutants.json` (guards of the token, refusal, pauses, restart pace).
- Official logo (rule of Louis 2026-12-05): forbidden, no logo. The Västtrafik portal terms (read 2026-12-03, repeated in the decision above) refuse the use of the brand and logo without special permission. Trademark owner not readable on vasttrafik.se (footer names no legal entity): notice says "their respective owner".

## Next patch

- Review r1 minors (`_lots/lot26/reviews/vastra-gotaland-transit-r1.md`): keep disruptions in /data and do not clear every stop on a stop change; docs say "new token and retry" but nothing happens within 60 s of the last request; a 403 on an accepted token renews it (surviving mutant); `apiCall` asks for a token before checking the service pause; one unreadable departure or disruption blocks the whole stop.
