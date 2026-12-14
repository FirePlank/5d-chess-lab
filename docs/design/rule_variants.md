# Rule variants: how the site is built for them

5D Chess Lab is growing variants that change the rules (4-player, Duck, Fog of war, and more in
[variant_catalog.md](variant_catalog.md)). This page is the structure that keeps each new one
cheap: **a variant is one small ruleset file and one line in a list**. The board, the game table,
clocks, records, the saved-game viewer and the page are shared.

## 1. What kind of variant is it?

Four classes, because each needs something different from the code:

| Class | What changes | Examples | Engine | Where it lives |
| --- | --- | --- | --- | --- |
| **Position** | the start setup only | Standard, Turn Zero, Princess, Chess960 | Kairos plays and analyses it | the variant picker (Play, Analysis) |
| **Display mode** | what *you* see; rules and record untouched | Blindfold | Kairos plays it normally | an option when creating a game |
| **Play format** | who controls a seat | Hand and Brain, consultation | Kairos as opponent or partner | an option when creating a game |
| **Rule variant** | the rules | 4-player, Duck, Fog of war, Atomic | not yet: the JS rules core | the Variants page (`#/variants`) |

Two rules decide the class:

- If Kairos can play it without knowing about it, it is **not** a rule variant (a position, a
  display mode or a format), and it gets engine play for free. Blindfold is a display mode: the
  game against Kairos is a normal game in which pieces aren't drawn.
- **Hidden information is a rule, not a display.** A fog "view" against Kairos would be unfair (the
  engine sees everything) and leaks (check, legal-move limits). Fog of war is a rule variant: no
  check, king capture wins, and the fog is part of the rules. Hidden-information modes are only
  offered where every player plays under the same information.

## 2. The code

```
static/js/variants/
  core/rules.js        the rules core: 5D for N seats on any board shape (no DOM)
  classic/ruleset.js   standard 2-player 5D (checked against Kairos: tests/variants-classic.mjs)
  four/ruleset.js      4-player 5D            (docs/design/four_player_5d.md)
  duck/ruleset.js      Duck 5D
  fog/ruleset.js       Fog of war 5D
  registry.js          the list: id, module path, badges
  board.js             the multiverse canvas for any ruleset
  page.js              #/variants: the list, the analysis board, the game table, saved games
static/css/variants.css
tests/four.mjs, tests/variants-*.mjs
```

### The core (`core/rules.js`)

One plain-JS 5D rules engine, used by the page, the tests and (later) the online server. It knows
the multiverse: timelines, board indexes (the board at index `v` belongs to seat `v mod N`; one
step in time is one full round), activation, the present, the must-move timelines, movement in
x, y, T, L, branching, check as "the next player could take a royal", legal-turn search,
elimination, points, records and notation. Positions are immutable (copy on write), so undo is a
stack and a record replays by folding its turns.

### A ruleset

A ruleset is data plus optional hooks. Everything the core does differently per variant goes
through one of these fields:

| Field | Meaning |
| --- | --- |
| `width`, `height`, `onBoard(x, y)`, `files` | the board shape (the cross is 14x14 minus corners) |
| `seats: [{name, letter, color, fwd, ldir, side}]` | players, pawn directions in space and across timelines, which side their timelines branch to |
| `setup()` | the start pieces |
| `promotes(seat, x, y)`, `castling`, `enPassant`, `pawnTimelineDouble` | piece rules |
| `check: 'next' \| 'none'` | 5D check, or none (king capture wins) |
| `stalemate: 'draw' \| 'out' \| 'win'` | what having no legal turn means (a draw, out of the game, or a win as in duck chess) |
| `teams`, `scoring` | Teams mode, FFA points |
| `hooks.afterMove(st, move, created)` | react to a move (the duck asks for placements here) |
| `hooks.placeOptions / place / pendingText` | placements the player must make before going on |
| `hooks.visibility(st, seat)` | hidden information: a per-square predicate the board draws as fog |
| `hooks.onCapture(st, move, created)` | runs before the core scores a capture (Atomic's explosion) |
| `hooks.filterMove(st, move)` | drop moves the variant forbids (Atomic: kings never capture, no self-explosion) |
| `hooks.extraMoves(st, seat)` | moves that are not a piece's: drops `{from: null, to, drop}` (Crazyhouse) |
| `hooks.turnStart(st, seat)` | may end the game when a turn starts (King of the Hill: a king held the hill) |
| `hooks.marks(st)`, `hooks.hand(st, seat)` | for the board and panel: squares to mark (the hill), a player's hand |
| `initVars(n)` → `st.vars` | the variant's own state (hands), copied with each position; replace, never mutate |

Each ruleset file also exports `meta`: name, player count, modes, a tagline and plain-language
rule bullets, shown on the Variants page. Adding a variant: write `variants/<id>/ruleset.js`,
add `{id, path, tags}` to `registry.js`, add `tests/variants-<id>.mjs`. The page, clocks,
records, viewer and board need no change unless the variant needs a new *kind* of hook.

New hooks are added to the core only when a variant needs them; helpers for hooks (`removeAt`,
`killRoyal`, `endGame`, `replaceLatest`) keep them short.

### Start positions

Two-player rule variants can start from any of the site's start positions (Turn Zero, Two
Timelines, the small boards, Timeline Invasion...): `core/positions.js` reads the position text
the Kairos rules give (`size 8x8 odd fen [board:timeline:turn:colour] ...`) and `withPosition(rs,
name, text)` returns the ruleset with that board size, those boards (`rs.start`), even timelines
(`rs.even`: -0 is stored as -1, as Kairos does) and promotion on the last rank. The core plays
unicorns, dragons, princesses and commoners too; positions with royal queens or brawns are not
offered yet. A record keeps `start: {name, text}`, so it replays without the Kairos rules.
`tests/variants-classic.mjs` checks the core against Kairos from every start position it plays
(every second game).

### Shared UI

- **`board.js`** draws any ruleset: rows are timelines, columns are board indexes (N per turn),
  each board thinly framed in the colour of the seat to move on it, the boards to play outlined in
  the accent colour (solid: must move; dashed: may), new boards fading in, explosions, the hill,
  pieces from the site's set (tinted to the seat colour for more than two players), grey for
  eliminated seats, the duck, drifting fog (a noise texture in two layers) from `visibility`, blindfold, arrows for travels, check (red)
  and threat (orange) glows, rotation per seat. It knows nothing about any particular variant.
- **`page.js`** has the list (cards with Play online, Analysis board and the rules "?"), the rules
  modal (shown the first time a variant is played, and from the "?" in the game header), the
  analysis board (#/variants/<id>: both sides move, no clocks; Kairos's engine card for the
  variants it plays, see §5; the start position,
  the mode and, with hidden information, whose view to show are in the side panel; stepping back
  and moving plays on from there, and → brings back the turns that followed) and the game table
  shared with online play: the action bar (Undo, Clear, Submit, the reason Submit is not allowed
  yet), placements, the hand and drops, Fischer clocks per seat, resign/draw/claim, the move list
  and stepping through history.
- **Online games are created like any game**: the site's game dialog (`setup.js`, "Create online
  game" and "Challenge a friend") has a Rules row (Standard, then every rule variant online), and
  for a rule variant shows the start positions it can use, the mode, the clock (no per-timeline
  delay), the side (a seat by colour for four players) and casual only. Rooms are listed in the
  home lobby beside the seeks (variant, start, seats taken, clock). A two-player room behaves as a
  seek: the creator stays in the lobby, a click on their own row cancels it, leaving the lobby
  cancels it, and when someone accepts, both go to the game. Only four-player rooms (and a
  friend's private room, for its link) have a waiting room, which lists every detail until each
  seat is taken.

## 3. Records

A game record is `{variant, mode, start, names, tc, turns}`; a turn is `{seat, moves}` with each
step a move `[l, v, x, y, l2, v2, x2, y2]`, a placement `[l, v, x, y]` or a drop `[l, v, x, y, kind]`, or `{seat, event}` (resign,
flag, claim, draw). `replay(ruleset, record)` checks every turn and gives every position. The
same record format is what online play and the server will store.

## 4. Online play

One path for every rule variant, built on the shared record format and rules core:

1. **The database** (`supabase/migrations/20261213120000_variant_games.sql`): a `variant_games` row
   per room: variant, mode, 2-4 seats (player ids, names), the record's turns, Fischer clocks per
   seat, status (`open`, `playing`, `over`) and result. `variant_join` takes a seat (the game starts
   when every seat is taken), `variant_leave` gives it back, `variant_rooms` is the lobby,
   `variant_apply` appends a turn (service role: the edge function), checking the seat, the turn
   number and the clock with lila's lag compensation, and the sweep (`variant_sweep`, every 10 s)
   lets flags fall, aborts a timed game whose first round isn't played within a minute and drops
   stale rooms. Clocks run once every seat has played a turn.
2. **The edge function** (`supabase/functions/game/variants.ts`): `variant_create`,
   `variant_turn` and `variant_view`. It imports the rules core and rulesets from
   `supabase/functions/_shared/variants/` (copies of `static/js/variants/`, made by
   `scripts/sync_variants_server.sh`; `tests/variants-online.mjs` fails while they differ),
   replays the record (the last position of a game is cached per worker) and checks the turn with
   `playTurn`. It sends the database the seat to move next, the end, and what a flag of each
   following seat to move would do, so a flag can fall without the rules.
3. **Hidden information**: a hidden variant's turns stay in `private.variant_turns` while the game
   is on (the public row has only their count). `variant_view` gives each player their view
   (`core/view.js`: the multiverse's shape, and on each board only the squares the ruleset's
   `visibility` shows them); spectators see no pieces. The end reveals the record.
4. **The page**: each variant card has *Create online game* (mode, clock, seat, private), the
   Variants page lists open rooms and games being played, and `#/variants/online/<id>` is the room
   (seats to take, a link to share) and then the game table playing only this player's seat, with
   the other seats' turns arriving by realtime. Finished games join the browser's saved games.

Not yet: draw offers between more than two players, disconnect claims (a player who leaves runs
out of time, or an untimed game ends as abandoned after a day without a turn), and ratings.

## 5. Engine support

Kairos plays **Atomic 5D, Duck 5D and Hex 5D** (the engine's `variants` feature, `src/variant/`
in the engine repository): its own search for these rules, generic over each variant's rules so
the standard engine is the same code with or without it. The page sends the core's position as
JSON (`variants/engine.js` `engineState`) to the engine's `vsearch` command and plays the turn it
answers (step records) with the core, which stays the source of truth: a turn the core refuses is
never played. `tests/variants-engine.mjs` checks the engine's rules against the core on random
games (every step, the positions after steps and submits, perft counts, the engine's own turns).

- The cards of these variants have **Play Kairos** (level 1 to 8, side, start position) and their
  tag **Kairos**; a game against Kairos is a game on the table like any other (`rec.engine`).
- Every rule variant's analysis board is on the Analysis page itself: `#/analysis?rules=<id>`
  (the old `#/variants/<id>` redirects there). The page's **Variant** dropdown picks the rules
  (Standard 5D or a rule variant) and its **Position** dropdown the start position; the variants
  page (`hostAnalysis`) draws the variant's board over the standard one and its panels in the
  standard panels' places (game info, engine card, moves, links).
- The engine card is the standard one (on/off, depth, lines, threads, memory, deeper; the same
  stored settings) with the line arrows on the board; variants Kairos doesn't play show it off.
- A paired desktop app (5D Chess Lab Engine 1.2+, Kairos 2.2+) runs the variant searches
  natively when its status lists the variant (docs/EXTERNAL_ENGINE.md, proto 3).
- `variants/kairos-play.js` holds the engine card and games against Kairos.

## Notation and the move list

Turns are written as the standard game writes them (Kairos's short 5dpgn): `(0T3)Nf3`,
`(0T5)Q>>xg4~ (>L-1)`, with only as much of the source square and the target board as tells
the move apart. Four players add the seat's letter to the board: `(0T3y)Nd12`. The variants'
marks follow lichess and chess.com: a drop `(0T4)N@e5`, the duck's square after the move that
made its board `(0T3)e4@e5`, `#` for a king lost (mated, captured, exploded) or a won game, and
`R`/`T` for a resignation or a flag. An Atomic capture needs no explosion note: as on lichess,
`x` is the explosion. The list is the standard game's: a numbered row per round, a column per
side (two players) or the round's four turns with seat dots.

## Inactive timelines

A king lost on an inactive timeline (captured in Fog, Duck or 4-player, exploded in Atomic) does
not end anything yet: it waits (`st.sleeping`) and counts the moment that timeline becomes
active. 4-player points for captures on an inactive timeline wait the same way. Otherwise a
timeline nobody has to play would decide games.

## Checks

As on the standard board, a "!" badge sits beside each timeline that must move where not moving
would leave a king in check (`passChecks`: every royal capture the next player would have if the
seat passed). A click shows those checks as red arrows, across timelines and time too; the
badges standing for the same checks go on and off together. In 4-player, threats (attacks by the
players after the next one, legal to leave) sit behind the same badges, in orange.
