# Västra Götaland Transit for Gladys Assistant

![cover](cover.png)

Unofficial external integration for [Gladys Assistant](https://gladysassistant.com):
the next departures and the traffic situations in effect at up to four stop areas of Västra
Götaland (Göteborg and the region), from the open APIs of Västtrafik (data under CC0 1.0): Planera Resa v4 and
Traffic Situations v1, with the free key and secret of your own application on the
[Västtrafik developer portal](https://developer.vasttrafik.se/).

Västtrafik and its logo are trademarks of their respective owner. This integration is unofficial and is not affiliated with Västtrafik, nor endorsed or sponsored by it. It uses no Västtrafik logo or brand.

This version was **never tested with a real key**: it was written from the official API definitions and tested
against simulated answers.

- Documentation: [English](docs/en.md), [français](docs/fr.md).
- Read-only: nothing is ever commanded.
- One access token for 24 hours, kept in memory; one request at a time; pauses on 429 and server errors;
  refused credentials never sent again on their own.

## Development

```bash
npm install
npm test            # node --test, fake Gladys of the SDK, virtual clock
npm run lint
npm run cover       # regenerates cover.png
```

See [CLAUDE.md](CLAUDE.md) for the layout and the rules the code keeps, and [TODO.md](TODO.md) for the decisions
and what is left to confirm with a real key.

## License

Apache-2.0 (see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).
