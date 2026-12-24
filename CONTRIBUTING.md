# Contributing

Chartwick is kept by one person in spare time. Answers can take a while, and some good ideas will not fit.

## Build and test

Go 1.27.3 or newer, Node.js 22.12 or newer, make; Linux is what it is built and tested on.

```bash
make build     # the page and the one binary bin/chartwick
make test      # Go and TypeScript tests; needs no network once the packages are there
make fixture   # the same server on made-up markets, to work on the page (docs/API.md, "Fixture server")
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) says how the parts are cut. The browser tests in `web/e2e` are not part of `make test`;
they run on every push, on made-up markets and without the internet (`.github/workflows/browser.yml`).

## What is welcome

- Reports of faults, with the symbol, the interval and the time: the data differ from place to place.
- Repairs with a test that fails without them.
- A figure or an indicator that is wrong, with the definition it should follow.
- Data sources whose operator describes the interface for the public.
- Better English or Chinese in the page. Every text is in both languages.

Please open an issue before you begin something larger, so that you do not work in vain. Not planned: several users on one server, connections to
brokers, a public service.

## Rules

- **No code, scripts, texts, icons or pictures from other charting products**, and no scripts of other authors without a licence that allows
  it here. Name the source of everything that is not your own, with its licence. The names of common indicators are fine; write them from the formula.
- No recorded answers of data providers in tests. Make up data of the same form.
- No keys, passwords, addresses or lists of your own holdings in issues, pictures or tests.
- New dependencies need a reason and a permissive licence (MIT, BSD, ISC, Apache-2.0), and a line in [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md).
- An indicator of the library needs an independent calculation in Python beside it: see `server/internal/indicators/library/check`.
- What you send in comes under the [MIT License](LICENSE) of this repository.

Security holes: not in an issue, see [SECURITY.md](SECURITY.md).
