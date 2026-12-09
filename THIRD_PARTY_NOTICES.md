# Third-party notices

## Västtrafik data

The integration reads, at run time, the open APIs of Västtrafik AB through the Västtrafik developer portal
(https://developer.vasttrafik.se/): the OAuth 2 token server (`ext-api.vasttrafik.se/token`), Planera Resa v4
(`ext-api.vasttrafik.se/pr/v4`) and Traffic Situations v1 (`ext-api.vasttrafik.se/ts/v1`). Each user reads them
with the key and secret of their own application, from their own Gladys.

Västtrafik data is provided under the Creative Commons CC0 1.0 Universal license (terms of use of the portal, read
on 2026-12-03). The data is not part of this repository and is **not covered by the Apache License** of this
repository. The terms of use also ask: use kept to what the purpose needs (technical limitations of each API's
documentation), no transfer of the API key to third parties, no ticket sale without written approval, and no use
of Västtrafik's brand or logo to advertise the use of its APIs without permission. Hence the descriptive name
"Västra Götaland Transit" (with "Unofficial" opening its description), no logo, and no Västtrafik colors on the cover.

No code of Västtrafik is used: the client is written from the API definitions served by the portal (OpenAPI of
Planera Resa v4, Swagger 2.0 of Traffic Situations v1), the portal's OAuth 2 guide and the documentation in
https://github.com/vasttrafik/api-pr-docs (Swedish; read, not copied). The test answers are built from those
definitions; none is a capture of the live service.

## gladys-testkit

`test/kit/clock.mjs` is copied from gladys-testkit (Apache-2.0, same author as this repository).

## npm dependencies

The only runtime dependency is `@gladysassistant/integration-sdk` (Apache-2.0); its license ships in
`node_modules/@gladysassistant/integration-sdk/LICENSE` of the image.

Västtrafik and its logo are trademarks of their respective owner. This integration is unofficial and is not affiliated with Västtrafik, nor endorsed or sponsored by it. It uses no Västtrafik logo or brand.
