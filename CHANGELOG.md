# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.2] - 2026-12-09

### Changed

- Trademark notice for Västtrafik (docs only; no logo, the portal terms forbid it)

## [0.1.1] - 2026-12-03

### Added

- The next departures at up to four stop areas of Västra Götaland (Planera Resa v4) and the traffic situations
  in effect there (Traffic Situations v1): one device each, with the next and following departure, the
  departures within 30 minutes, a summary, the situations count and the most severe situation.
- Platform and line filters per stop.
- The scene trigger "New traffic situation at a stop".
- OAuth 2 client credentials: one access token kept in memory until it expires, token requests 60 s apart at
  least, one renewal and retry on a 401 of an API that accepted the token; refused credentials never sent again
  until they change or the button's retry gets a token; pauses on 429 and server errors, kept in `/data`.

[Unreleased]: https://github.com/LM1LC3N7/gladys-vastra-gotaland-transit/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/LM1LC3N7/gladys-vastra-gotaland-transit/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-vastra-gotaland-transit/releases/tag/v0.1.1
