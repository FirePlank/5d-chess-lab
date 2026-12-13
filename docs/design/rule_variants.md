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
  page.js              #/variants: the list, the hot-seat game table, saved games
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

Each ruleset file also exports `meta`: name, player count, modes, a tagline and plain-language
rule bullets, shown on the Variants page. Adding a variant: write `variants/<id>/ruleset.js`,
add `{id, path, tags}` to `registry.js`, add `tests/variants-<id>.mjs`. The page, clocks,
records, viewer and board need no change unless the variant needs a new *kind* of hook.

New hooks are added to the core only when a second variant would use them: the catalogue lists
the next ones (`onCapture` for Atomic and Crazyhouse, `onSubmit` for King of the Hill and N-check,
drops).

### Shared UI

- **`board.js`** draws any ruleset: rows are timelines, columns are board indexes (N per turn),
  each board framed in the colour of the seat to move on it, must-move boards outlined thickly,
  pieces from the site's set (tinted to the seat colour for more than two players), grey for
  eliminated seats, the duck, fog from `visibility`, blindfold, arrows for travels, check (red)
  and threat (orange) glows, rotation per seat. It knows nothing about any particular variant.
- **`page.js`** is the game table: hot-seat turns, the action bar (Undo, Clear, Submit, the reason
  Submit is not allowed yet), placements, Fischer clocks per seat, resign/draw/claim, a curtain
  between turns for hidden-information variants, the move list, stepping through history, and
  records saved in the browser (the current game survives a reload; finished games are listed on
  the Variants page and replay in the same table).

## 3. Records

A game record is `{variant, mode, names, tc, turns}`; a turn is `{seat, moves}` with each step a
move `[l, v, x, y, l2, v2, x2, y2]` or a placement `[l, v, x, y]`, or `{seat, event}` (resign,
flag, claim, draw). `replay(ruleset, record)` checks every turn and gives every position. The
same record format is what online play and the server will store.

## 4. Online play (next)

The online infrastructure (Supabase: seeks, live games, clocks, signed broadcasts, the `game` edge
function that checks every action with Kairos) is built around 2-player games and the engine's
rules. Rule variants need, once for all of them:

1. a `variant_games` table: variant id, mode, seats (2-4 player ids), the record's turns, clocks,
   status; and RPCs to create a room, take a seat, append a turn (checking seat, turn number and
   clock) and resign;
2. the edge function importing `core/rules.js` (plain ES module, runs in Deno as is) to replay the
   record and check the new turn before the database takes it;
3. for hidden information: the server sends each player only their view (the fog ruleset's
   `visibility` decides what), and the record is revealed at the end;
4. the game table's hot-seat loop becomes "my seat only", with the opponents' turns arriving by
   realtime.

Because the record format and the rules core are shared, this is one piece of work for every
rule variant, not one per variant.

## 5. Engine support (later)

A rule variant can get Kairos support when it is popular enough: the Rust core would need the
same switches (N seats, check off, hooks for placements). Until then the Variants page says
"Hot-seat" and saved games can be replayed and stepped through, but not analysed.
