# Live game latency audit (2026-12-20)

What happens between pressing Submit in a live game and (a) the mover's clock stopping, (b) the
server having validated and stored the action, (c) the opponent seeing the action and their
clock starting. This is analysis only. Nothing in code or the database was changed.

## Done (2026-12-20)

All nine items below were implemented, deployed and measured again the same way (1–7 first,
then 8 and 9).

| Change | Where | Result |
|---|---|---|
| 1. The mover's clock stops at Submit | `online.js` `submit`, `clockView` | Stops on the next clock tick: 9 ms after Submit in the browser test |
| 2. The opponent's clock starts on the verified broadcast | `online.js` `onBroadcast`, `clockView`, `turnDelay` | Starts on the next tick after the move appears (81 ms in the browser test); no freeze, no jump |
| 3. Public rows come by database broadcast on private topics `live:<id>` and `live:lobby` | migration `20261220170000_live_latency.sql` (`feed_send`, a read-only policy on `realtime.messages`), `net.js` `live({topic})`, `online.js`, `home.js`, `broadcast.js` | Opponent's row: **135–153 ms** median after Submit vs **439–459 ms** for `postgres_changes` measured in the same games |
| 4. `Access-Control-Max-Age: 7200` | `functions/game/index.ts` | Moves 25 s apart: 178 ms in the browser, with no new preflight |
| 5. The rules core is preloaded as the worker boots | `_shared/rules.ts` | First use of the rules core after a cold boot is ~125–170 ms, the same as warm |
| 6. The move reply carries the new row | `game_apply_move`, `online.js` `send` | The mover's page gets the server's clocks with the reply (~189 ms after Submit in the browser test) |
| 7. The worker keeps the last state of each game it played | `functions/game/index.ts` `held`, `move` | The DB function starts **~100 ms** after Submit vs ~160–176 ms before (one database round trip fewer) |
| 8. The clocks redraw on every state change, and their ticks land on the display's boundaries | `online.js` `scheduleTick`, `tick`, `render` | The opponent's move and our clock starting show in the same DOM update (0 ms; up to 100 ms before) |
| 9. A ping locks the game row only when evaluate has something to decide | migration `20261220180000_ping_no_lock.sql` (`private.evaluate_due`) | In a game under way with both players connected, pings no longer hold the row a move needs |

Notes:

- **Bundling the core with the function was tried and dropped.** The deploy API refuses the raw
  5.5 MB file; gzipped it uploads. But cold boots measured 150–1,230 ms with or without it, and
  the core's first use took the same either way. The cold cost is the platform's worker boot,
  not the download.
- **`live_games` left the `supabase_realtime` publication** (migration
  `20261220190000_live_games_unpublished.sql`) once `realtime.subscription` showed no page
  listening to it any more. Pages no longer fall back to `postgres_changes` for live games.
- **Spikes remain, and they are outside this code.** The move reply now carries `timing`, the
  worker's own time split into reading the row, the rules core, replaying, and the
  `game_apply_move` round trip. In two probe games after item 9, three moves took 0.7–1.1 s
  round trip while the worker's own total for them was 72–185 ms. The rest is spent before the
  handler runs, in Supabase's gateway or its worker scheduling, not in a row lock.
- **The largest cost left inside the worker is the PostgREST hop.** The `game_apply_move` round
  trip takes 60–145 ms (median ~75 ms), of which the function itself is ~13 ms. A direct pooled
  Postgres connection from the worker (item 7, option a) is the next step for that.

## TL;DR

- **The move itself already reaches the opponent fast.** The signed Realtime broadcast
  (`online.js` `broadcast` / `onBroadcast`) shows the action on the opponent's board about
  **35 ms** after Submit. That is already lichess-class.
- **The clocks are what look slow.** Both clocks wait for the database row to come back over
  Realtime:
  - On the mover's page, the mover's own clock keeps running after Submit.
  - On the opponent's page, the opponent's clock stays frozen.
  - When the row arrives, both clocks jump.
- How long the row takes, measured warm from Helsinki:

  | Game type | Delay until the row arrives |
  |---|---|
  | Private game (DB broadcast "feed") | ~210 ms median |
  | Public game (`postgres_changes`) | ~520–610 ms median |
  | Spikes (3 of 32 moves) | 0.9–3.8 s |
  | In a browser | add ~50–90 ms of CORS preflight |

  **Public games, where the user mostly plays, show roughly half a second of visible clock
  lag on every move, and sometimes more than a second.**
- **Biggest wins, in order:**
  1. Stop the mover's clock at Submit, and start the opponent's clock when the broadcast
     arrives (client only).
  2. Send public games' row updates by DB broadcast instead of `postgres_changes`. This saves
     ~310 ms median. The `postgres_changes` WAL poller is also by far the largest consumer of
     DB time.
  3. Add `Access-Control-Max-Age` to the edge function's CORS headers (one line, saves one
     round trip per move).
  4. Load the rules WASM without a network fetch on a cold edge isolate (the spikes).
  5. Cut the edge function's two HTTP hops to PostgREST.

## How it was measured

- **Client:** Windows desktop in Finland. Cloudflare PoP is HEL. Server time was synced from
  the fastest of 5 `ping` RPCs (best RTT 63–69 ms, so the offset error is about ±33 ms).
- **Region:**
  - Edge function: `x-sb-edge-region: eu-central-1`.
  - DB: `db.iazwinlpwqcdamnybzll.supabase.co` resolves to `2a05:d014:…`, which is AWS
    eu-central-1 (Frankfurt), via the eu-central-1 pooler.
  - Edge and DB are in the same region.
- **Base RTTs, warm keep-alive from Node:**
  - Edge function rejecting at once (`{"action":"move"}`, no token): **65 ms** median.
  - PostgREST RPC `row_by_id` on a missing id: **64 ms** median.
  - New connection: about +30 ms TLS.
- **Probe:** `lat.mjs` (scratchpad; not in the repo) played three test games between two
  anonymous players:
  - one private game of 10 plies and two public games of 10 and 12 plies (32 timed moves);
  - Standard, 5+3, all resigned afterwards;
  - it spoke the same protocol as the page: edge `move`, Realtime websocket joins on
    `game-<id>` (+ `feed:<feed>` for private games), and a `move` broadcast sent just
    before the HTTP request, as `submit()` does.

  For each move it recorded the timings in the table below. Times are from the start of the
  `move` request (≈ Submit).

  | Measure | What it is |
  |---|---|
  | `http` | The edge `move` request's full round trip. |
  | `applied_at` | The row's `turn_started_at` (the `clock_timestamp()` at the start of `game_apply_move`), converted to local time. |
  | `opp_bcast` | When the opponent's socket got the broadcast. |
  | `opp_row` / `own_row` | When each socket got the updated row. For public games, `commit_to_opp` comes from the Realtime `commit_timestamp`. |

- **Browser:** the same edge request from the live site's origin in the built-in browser:
  - 57–70 ms when sent back-to-back;
  - **113–160 ms** when sent 6.5 s apart, because a new CORS preflight is needed each time
    (see below).
- **Database:** `pg_stat_statements` (reset 2026-10-23), read-only.
- **Server replay cost:** timed locally with the same `kairos-server.wasm` and
  `_shared/rules.ts` logic, on the longest public game in `games` (126 plies).

## Measured numbers (warm, medians [min..max])

| Measure (ms after Submit) | Private game (feed broadcast), n=10 | Public games (`postgres_changes`), n=22 |
|---|---|---|
| Opponent sees the broadcast move | **37** [35..38] | **34** [33..52] |
| DB function starts (`applied_at`) | 176 [148..459] | 160 [131..2201] |
| HTTP `move` response | 217 [189..1047] | 205 [168..3783] |
| Opponent gets the row (their clock starts) | **212** [185..510] | **~560** [323..2286] |
| Mover gets its own row (own clock stops) | **215** [185..510] | **~560** [322..2286] |
| Row delay after commit | 37 [33..52] | **~320** [82..555] |

Add ~50–90 ms to every row except the broadcast in a real browser, for the preflight.

- **Database functions** (`pg_stat_statements`, all calls since 2026-10-23):

  | Function | Calls | Mean | Max |
  |---|---|---|---|
  | `game_apply_move` | 15,830 | **13.1 ms** | 2.7 s |
  | `ping` | 245,220 | 5.2 ms | 4.7 s |

- **Realtime's `postgres_changes` WAL poll query:**
  - **3,373,772 calls, 7.5 ms mean, 5.7 s max, 25,444 s total.**
  - That is about 20× the next consumer (`ping`, 1,270 s) and 120× `game_apply_move`
    (207 s).
- **Server replay:** a full replay plus the new action takes 1–4 ms native even at 125 plies.
  The tree JSON is 23 KB at 125 plies. Replay is **not** a meaningful cost.
- **Cold start:** `kairos-server.wasm` is 5.5 MB from GitHub Pages (`Cache-Control:
  max-age=600`). Fetching it took 0.32–0.88 s from here. A cold edge isolate fetches and
  compiles it before its first move.

## Where the time goes

### The path of one action

1. **Submit (`online.js:677` `submit`).** The action is played locally and drawn at once.
   `pending` is set, the signed broadcast is sent (`broadcast`, ECDSA sign, about 1 ms), then
   `send` → `edge('move')` (`net.js` `edge`).
   **The mover's own clock keeps running.** `timeLeft` (`online.js:1127`) only freezes the
   mover's clock for `this.ahead`, the *opponent's* broadcast action. It ignores
   `this.pending`.
2. **Browser → edge.** The request has an `Authorization` header and a JSON content type, so
   it needs a CORS preflight. The edge function's CORS headers (`supabase/functions/game/index.ts:209`)
   have no `Access-Control-Max-Age`, so Chrome caches the preflight for only 5 s. Moves are
   nearly always more than 5 s apart, so **almost every move pays an extra round trip
   (~50–90 ms)**. PostgREST sends `max-age: 3600`, so its RPCs don't pay this.
3. **Edge function (`index.ts` `case 'move'`)**, about 110–130 ms before the DB function
   starts:
   - `db.game(id)`: a PostgREST GET through the public API gateway. This is the first hop.
   - `rules()`: free when warm. On a **cold isolate** it fetches the 5.5 MB WASM from GitHub
     Pages and compiles it, about 0.4–1 s. This matches the observed spikes (e.g. ply 0
     `applied_at` 734 ms; ply 6 `applied_at` 2201 ms).
   - `playAction`: replays the whole game in 1–4 ms. `positionKey` is negligible.
   - `db.rpc('game_apply_move')`: the second PostgREST hop through the gateway.

   The edge's own work is about 10 ms. The rest is two sequential HTTP round trips out of the
   edge isolate, through Kong/PostgREST, to the database.
4. **`game_apply_move`** (13 ms mean). It does this, all as one transaction:
   - `private.evaluate` (`FOR UPDATE` on the row, plus presence lookups for both sides);
   - `SELECT … FOR UPDATE` again;
   - up to 4 fair-play inserts (`move_signals` twice, `position_keys`, `live_prints`);
   - `store_play` (a whole-row UPDATE).

   It is not the bottleneck. Its 2.7 s max is probably lock waits: `ping` from each player
   (every 5 s) also runs `evaluate`, which takes the same row lock.
5. **The response returns about 40 ms after the DB function starts.** It holds only
   `{ok, ply, comp}`, so the mover's page learns nothing new from it. It waits for the row
   from Realtime.
6. **Realtime row delivery:**
   - **Private games:** trigger `live_games_feed_send` → `realtime.send` → broadcast on
     `feed:<feed>`. It arrives **~37 ms** after the commit.
   - **Public games:** `postgres_changes` on `live_games` (`net.js` `live()`). Realtime polls
     the logical replication slot, then filters and authorizes each subscriber. It arrives
     **~320 ms median (82–555 ms)** after the commit. This is the largest single delay in a
     public game.
7. **Opponent's page:**
   - `onBroadcast` (`online.js:718`) shows the action at ~35 ms and freezes the mover's
     clock at `ahead.at`.
   - **The opponent's own clock does not start.** `color_ticking` is still the mover, so it
     stays frozen until `applyRow` gets the row. Then it starts from the DB's
     `turn_started_at`, already ~37 ms (private) or ~320 ms (public) old, so it jumps.
   - Lag compensation covers this in the *accounting*: the page's `think_ms` counts from
     `turnSeen`, which the broadcast sets. But the *display* is frozen, then jumps.
   - A reply made before the row arrives is queued (`this.queued`). It is sent only after
     `applyRow`, so a fast reply in a public game also waits ~500 ms.
8. **Clock repaint.** `tick()` runs on `setInterval(…, 100)` (`online.js:148`), and
   `render()` doesn't call it. Any clock change appears up to 100 ms late (50 ms on average).

### Visible result (public game, warm, in a browser)

| t (ms) | Mover's page | Opponent's page |
|---|---|---|
| 0 | Action drawn; **own clock still running** | – |
| ~35 | | Action drawn, mover's clock frozen; **own clock frozen** |
| ~250–300 | Server has stored it (HTTP ok, nothing shown) | |
| ~600–700 | Row arrives: own clock snaps back (lag compensation) + increment; opponent's clock starts | Row arrives: own clock starts, already ~0.35 s down |
| spikes 1–4 s | the same, much later | the same, much later |

Lichess on the same move: the mover's clock stops at the click. The opponent's clock starts
when the single move message arrives, with its clocks already in it.

## How lichess does it (lila source)

- **Optimistic local clock stop.** In `ui/round/src/ctrl.ts` `actualSendMove`,
  `this.clock.stopClock()` freezes the mover's clock *before* the socket send. The elapsed
  time goes along as `millis` (the client move time for lag compensation).
- **One websocket, one message, immediate ack.** `ui/lib/src/socket.ts`: moves are
  `ackable`, re-sent until acked. There is no HTTP, no preflight and no second channel.
- **Server applies in memory and publishes before persisting.**
  `modules/round/src/main/GameProxy.scala` `save` keeps the game in the actor's cache and
  only *schedules* the DB flush (`scheduleFlushProgress`), except for important events. The
  move events go to both players at once.
- **Clocks travel with the move.** In `ctrl.ts` (around line 480) the move event carries
  `clock {white, black, lag}`. The receiver calls `clock.setClock` with `delay = 0` for the
  side now to move, so the opponent's clock starts the instant the move arrives. It is
  corrected by the server's numbers in the same message, so there is no second update and no
  jump.
- **Server-side lag compensation** (`MovePlayer.scala` `compensated`, `chess` `LagTracker`):
  a quota per player, as the site's `lag_quota` already copies.

The site already has the "move to the opponent before persistence" part (signed broadcast). It
lacks the clock side: there is no local stop on submit, and no clock start on the broadcast.
The authoritative clock state also arrives by a second, slower channel.

## Improvements, ranked (latency saved ÷ effort)

| # | Change | Saves (visible) | Effort | Touches |
|---|---|---|---|---|
| 1 | **Stop the mover's clock at Submit** | The whole own-row wait: ~210 ms private, ~550 ms public, seconds on spikes | Tiny | `online.js` |
| 2 | **Start the opponent's clock on the verified broadcast** | ~175 ms private / ~500 ms public of frozen clock + the jump | Small | `online.js` |
| 3 | **Public games: row updates by DB broadcast, not `postgres_changes`** | ~280–320 ms median on every row (and the tail up to 555 ms); big DB load cut | Small–medium | migration + `net.js` |
| 4 | **`Access-Control-Max-Age` on the edge function** | ~50–90 ms on nearly every move | One line | `functions/game/index.ts` |
| 5 | **No WASM download on a cold edge isolate** | 0.4–1 s+ spikes | Small–medium | `_shared/rules.ts`, deploy workflow |
| 6 | **Return the new clock state in the move response** | Mover's page gets authoritative clocks ~40 ms after apply, whatever the Realtime path | Small | `game_apply_move` migration, `online.js` `send` |
| 7 | **One DB hop from the edge (or a direct pooled connection)** | ~50–90 ms off (b), and off (c) | Medium | `functions/game/index.ts`, maybe new RPC |
| 8 | **Repaint the clocks on every state change** | 0–100 ms (avg 50) | Tiny | `online.js` |
| 9 | Keep `ping` from taking the game row lock | Tail (the 2.7 s max) | Small | `ping` / `evaluate` migration |

### 1. Stop the mover's clock at Submit (client)

**Where:** `online.js:677` `submit()` and `online.js:1127` `timeLeft()`.

**Change:** in `submit()`, record `this.pending = { ply, lan, at: serverNow() }`. In
`timeLeft()`, when `this.pending && this.pending.ply === r.ply && r.color_ticking === side`,
use `this.pending.at` as `now`, as is already done for `this.ahead`.

Optionally, also show the opponent's clock as running from `pending.at`, as lichess does not:
lichess shows it only on the server event. The safer choice is to only stop our own clock.
This fixes (a) entirely and costs nothing in correctness: the server's numbers replace it
when the row lands. In `send()`, an `error` reply already clears `pending`, which restarts
the clock.

### 2. Start the opponent's clock on the verified broadcast (client)

**Where:** `online.js:718` `onBroadcast()`, `timeLeft()`, and `tick()`.

**Change:** while `this.ahead` is set, treat the side to move as `3 - r.to_move`, ticking
from `ahead.at`:
- Increment: the mover's `side_inc`, already known from `sideClock(r, side)`.
- Turn delay for the new turn: `delay_ms + tl_delay_ms × active`. The `active` count comes
  from the rules view of the new node (`view.active[1] - view.active[0] + 1`), as the edge
  computes it.

When the row arrives, `applyRow` replaces it with the server's values. The server's
`turn_started_at` is later than `ahead.at`, so the correction is in the player's favour: the
clock ticks back up by ~35 ms (private) or ~300 ms (public) at worst, instead of jumping
down.

This is exactly lichess's `setClock(…, delay=0)` for the side to move. Lag compensation
already measures from `turnSeen`, which the broadcast sets, so the accounting doesn't
change.

### 3. Public games: row updates by DB broadcast (server + client)

**Where:**
- `private.feed_send` (`20261218120000_private_games.sql:91`, live in the DB).
- `net.js` `live()`.
- `online.js` `openGame()` (`feed: r.game.feed`).
- The `supabase_realtime` publication.

**Change:**
- Make the trigger also send for public rows: `realtime.send(…, 'row', 'game:' || r.id, false)`
  for `not r.private`. The topic is public, which is fine because the row is public anyway.
- Subscribe to that topic instead of `postgres_changes`.
- Then drop `public.live_games` (and, separately, `variant_games`, `seeks` and
  `active_players`, if their subscribers are moved the same way) from the
  `supabase_realtime` publication.

**Measured effect:** private-game rows arrive 37 ms after commit; public-game rows arrive
~320 ms after commit. It also removes most of the 25,444 s of cumulative WAL-poll query
time, the largest DB cost on the project.

**Check before relying on it:** the payload. `to_jsonb(r)` sends the whole row, including
`position` and `moves`, and that grows. `realtime.send` payloads are capped by Realtime's
message limit (~256 KB–1 MB by plan). `games.moves` is at most 4.8 KB today, but custom
`position`s can reach tens of KB. Consider sending only the changed fields.

### 4. CORS max-age on the edge function (one line)

**Where:** `supabase/functions/game/index.ts:209` `CORS`.

**Change:** add `'Access-Control-Max-Age': '7200'` (Chrome's cap).

**Effect:** removes the preflight from almost every move: 57–70 ms back-to-back vs 113–160 ms
after a 6.5 s gap in the browser. The OPTIONS request is also served by the edge runtime, so
on a cold isolate it can itself wait for a boot. A pure win.

### 5. Kill the cold-start WASM fetch (edge)

**Where:** `supabase/functions/_shared/rules.ts` `load()`.

**Problem:** it fetches `kairos-server.wasm` (5.5 MB, `max-age=600`) from GitHub Pages on
the first request in each isolate. 3 of the 32 probe moves had 0.7–3.8 s stalls: `applied_at`
734 ms / 2201 ms / 824 ms, one with 1.6 s more after apply. These match isolate boots.

**Options**, best first:
- Ship the WASM inside the function bundle and read it from disk with `Deno.readFile` (the
  CLI can include static files) instead of over the network. This keeps the "server has the
  rules the site was built with" property if the deploy workflow copies the same build.
- Start `load()` at module top level, so the fetch overlaps the boot and the first request's
  other work.
- As a stop-gap, a `pg_cron` + `pg_net` ping every minute keeps one isolate warm. It doesn't
  help when the platform scales out to a second isolate.

The edge function logs could confirm the boot correlation. The Supabase MCP had no
permission for `query_logs` in this session.

### 6. Return the clock state in the move response

**Where:**
- `game_apply_move` (latest in `20261219140000_fairplay_human_games.sql:230`): return
  `white_ms, black_ms, color_ticking, turn_started_at, turn_delay_ms, to_move, ply` along
  with `ok`.
- `online.js:753` `send()`: merge them into `this.row` when `res.ply > this.row.ply`, and
  render.

**Effect:** the mover's page has authoritative clocks at `http` (~200 ms) instead of at
`own_row` (~560 ms public). It is redundant once #3 is done, but cheap and robust against
Realtime hiccups.

### 7. One hop from the edge to the DB

**Where:** `index.ts` `postgrest()` and the `move` case.

**Problem:** the edge makes two sequential HTTP round trips through the public gateway:
`live_games?select=…`, then `rpc/game_apply_move`. Those take about 110–130 ms before the DB
function starts, against about 10 ms of real work.

**Options:**
- **(a)** A direct pooled Postgres connection from the edge (Supavisor transaction mode, same
  AWS region). Each query becomes about 1–3 ms, which saves most of ~100 ms.
- **(b)** Keep HTTP but cut it to one hop: cache the last game per isolate,
  `{id, ply, position, moves, white, black}`, and play from the cached node when
  `body.ply === cached.ply`. `game_apply_move` already re-checks ply, turn and player under
  the row lock, so it rejects a stale cache with `resync`. On `resync`, refetch and retry
  once. This saves one hop (~40–60 ms) on the usual path.

Persisting before publishing, as lila avoids, stays as it is. The broadcast already gives the
opponent the move early, and #1–#2 hide the rest.

### 8. Repaint the clocks on every state change

**Where:** `online.js` `applyRow`, `onBroadcast`, `submit`, plus `tick()`. Optionally
`online.js:148`.

**Change:** call `this.tick()` at the end of each. Optionally switch from the fixed 100 ms
interval to lichess's boundary-aligned `setTimeout` (`clockCtrl.ts` `scheduleTick`).

**Effect:** removes 0–100 ms between a clock state change and the screen.

### 9. Lock contention from `ping`

`ping` with page `game` calls `private.evaluate`, which does `SELECT … FOR UPDATE` on the
`live_games` row. That happens every 5 s per player, and `game_apply_move` calls `evaluate`
again too. A move that lands during a ping waits for the ping's transaction.

**Options:** have `ping` call `evaluate` only when there is something to evaluate (a claim, a
flag near zero, the game ended), or use `FOR UPDATE SKIP LOCKED` / `NOWAIT` in `ping`'s path.

**Effect:** a tail improvement (`game_apply_move` max 2.7 s, `ping` max 4.7 s), not the
median.

### Things that are already fine (not worth changing for latency)

- The server-side replay: 1–4 ms at 125 plies. Moving validation into the DB or caching
  trees would gain almost nothing.
- `game_apply_move`'s body: 13 ms mean.
- The signed broadcast: ~35 ms to the opponent. ECDSA sign and verify are about 1 ms.
- A Postgres function versus an edge function as such. Region placement is already
  co-located (eu-central-1). The cost is hops and the CDC path, not where the logic runs.

## Test games created

There were three anonymous test games (one private, two public, Standard 5+3), each resigned
after 10–12 plies. They are ordinary finished rows in `games` from two throwaway player
tokens. No other writes were made.
