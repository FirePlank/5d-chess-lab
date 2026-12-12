# 5D Chess Lab

Play, learn and analyse
[5D Chess with Multiverse Time Travel](https://en.wikipedia.org/wiki/5D_Chess_with_Multiverse_Time_Travel)
in your browser: **<https://fireplank.github.io/5d-chess-lab/>**

![The analysis board](docs/screenshot.png)

5D Chess Lab is an unofficial fan project, not affiliated with Thunkspace. Its engine is
[Kairos](https://github.com/FirePlank/5d-chess-engine), compiled to WebAssembly and run in your
browser.

## Features

- **Online play:** a live lobby, private challenges, clocks with 5D's per-timeline delay, chat and
  spectators. Sign in with Discord, Google or Lichess for rated games (Glicko-2, as on lichess).
- **Play Kairos** at eight levels, on any variant or from any position.
- **Analysis:** load 5dpgn, 5DFEN or 5DUCI, step through every timeline on one board, see live
  engine lines, build variations and run a lichess-style game review.
- **Learn:** an interactive tutorial, checkmate practice and puzzles.
- **Board editor** for any position, with the 5DFEN kept in sync.
- **Broadcast:** a control panel and an OBS overlay for streaming games
  ([docs/streaming.md](docs/streaming.md)).
- **External engine:** run Kairos natively with the
  [5D Chess Lab Engine](https://github.com/FirePlank/5d-chess-lab-engine) app for deeper analysis
  ([protocol](docs/EXTERNAL_ENGINE.md)).

## Running it locally

```bash
rustup target add wasm32-wasip1-threads wasm32-wasip1   # once
cargo wasm          # the browser build of Kairos
cargo wasm-server   # the build the online-play server checks moves with
cargo web           # serves the site at http://127.0.0.1:8080/
```

`cargo web` takes `--port`, `--host`, `--threads` and `--hash`. Online play still talks to the
project's Supabase backend; the local server only serves the pages.

The engine is the `kairos` crate, pinned to one commit by `Cargo.lock`. To try a local engine
change:

```bash
cargo wasm --config 'patch."https://github.com/FirePlank/5d-chess-engine".kairos.path="../5Dchess_engine"'
git checkout Cargo.lock
```

## Tests

The checks in `tests/` are Node scripts, for example:

```bash
node tests/smoke.mjs        # load, view and search through the browser build
node tests/navigation.mjs   # board navigation
node tests/online-sql.mjs   # the online-play database, in PGlite
```

The Pages workflow runs them all before deploying.

## Layout

| Path | What |
| --- | --- |
| `static/` | The site: plain HTML, CSS and ES modules, no build step |
| `wasm/` | The browser build of Kairos |
| `server/` | `kairos-web`, the local server |
| `supabase/` | Online play: database migrations and edge functions |
| `tests/` | Node checks |
| `docs/` | Design notes and setup guides |

## Documentation

- [Online play and accounts](docs/ONLINE_PLAY.md): the Supabase backend, clocks, sign-in setup
  and how the site is published
- [Game review](docs/GAME_REVIEW.md)
- [Fair play](docs/FAIR_PLAY.md)
- [Streaming](docs/streaming.md)
- [External engines](docs/EXTERNAL_ENGINE.md)

## License

GNU General Public License v3.0, see [LICENSE](LICENSE). [NOTICE](NOTICE) lists code from other
projects in the engine. Piece images: `static/pieces/attributions.txt`. Sounds: the standard
lichess theme ([provenance](static/sounds/README.md)).
