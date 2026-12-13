# 5D chess variant catalogue

What else 5D Chess Lab could offer beyond the start positions it has now: a classification of
"variants" (so the site never mixes up a start position, a way of showing the game and a change of
rules), a catalogue of established chess variants and 5D-native ideas, each worked through for
time travel and timelines, and a ranked shortlist.

Status at the time of writing (2026-12): positions are in the Kairos engine
(`5Dchess_engine/src/core/variants.rs`) and the site's `static/js/variant-picker.js`. The plain-JS
rule core (`static/js/variants/core/rules.js`) has 4-player (FFA with points, Teams), Duck 5D and
Fog of war 5D in progress (`variants/four`, `variants/duck`, `variants/fog`). Blindfold is the one
display mode planned against Kairos.

Research note: established variants are well documented (lichess, chess.com, Wikipedia; links
inline). For 5D-specific community proposals there is little that is indexable: r/5DChess and the
5D chess Discord don't show up in web search, so the 5D-native ideas below are mostly ours. The
public ones found were an infinite-board / infinite-dimensions thread on Steam
([Steam](https://steamcommunity.com/app/1349230/discussions/0/3737376621731294239)), "6D chess",
where each game switches ruleset in a new dimension
([chess.com forum](https://www.chess.com/forum/view/chess-variants/6d-chess-idea)), and
simultaneous-order 5D Diplomacy
([GitHub](https://github.com/Oliveriver/5d-diplomacy-with-multiverse-time-travel)).

---

## 1. Classification

### 1.1 Four classes

| Class | What changes | Examples | Who checks legality | Kairos? |
| --- | --- | --- | --- | --- |
| **A. Positions** | The start setup only (board size, pieces, timelines). Rules are standard 5D. | Standard, Turn Zero, Princess, Two Timelines, Very Small - Open, a future Chess960 | Kairos (wasm) | Yes: play and analyse |
| **B. Display modes** | What *you* see of a game played under the standard rules. Everyone still has full information: the move list is complete and nothing in the rules depends on what is hidden. | Blindfold, Present-only ("Amnesia"), Blind pieces | Kairos | Yes: you take the handicap, the engine plays normally |
| **C. Play formats** | Who controls a seat (several people, or a person plus the engine, share a side). The rules and the board stay standard. | Hand and Brain, Consultation (two players per side), later Vote | Kairos | Yes: Kairos can be the opponent, or the hand or the brain |
| **D. Rule variants** | The rules: movement, win condition, extra placements, number of seats, or hidden information. | 4-player FFA/Teams, Duck, Fog of war, Atomic, Crazyhouse, King of the Hill, N-check | JS rule core | No engine yet. Human vs human, hot-seat or online |

**The line between B and D: a hidden-information mode is fair against an engine only if the
engine plays under the same information.** Blindfold passes: the rules are perfect-information,
the move list announces every move, and the human hides the pieces from themselves as a handicap
(as in lichess's blindfold preference). A "Fog display over the standard rules" against Kairos
fails: the fog hides the opponent's moves themselves, Kairos sees everything, and under the
standard check rule the fogged player could not even know why a move is illegal. **So Fog of war
exists only as a rule variant (class D) for human-vs-human play** (king capture wins, no check,
as in chess.com's Fog of War). Against an engine it comes back only if a fog-aware bot is built
(one that sees only its own fog, like lichess's Fog/Kriegspiel bots would need to). Rule for
display modes: *a display mode may change how the game is drawn, never what information the
rules and the move list give you.*

Hand and Brain goes in C, not B or D: nothing is hidden and the rules don't change. The brain's
announcement (a piece kind) only limits which move the hand may pick, and that is a constraint
on the seat's controllers, not on the game. Because the game record is a standard 5D game, Kairos
can analyse it, and it can fill any of the roles.

### 1.2 Cross-cutting axes

These cut across classes C and D. A variant is a point on each axis, and the badges below are
taken from these axes.

| Axis | Values | Notes for 5D |
| --- | --- | --- |
| Seats | 2; 4 (FFA); 2v2 (Teams); several people per seat (format) | The core cycles boards through N seats (board v belongs to seat v mod N), so a step in time is one round. |
| Information | full; voluntarily hidden (B); hidden by the rules (Fog, Kriegspiel) | Rule-hidden information needs a **server-side per-seat view** online (the client must never receive the full state) and a **privacy screen** in hot-seat play. |
| Extra input | none; placements (duck, gating); drops (Crazyhouse) | Placements already exist as core hooks (`afterMove` → `pending`, `placeOptions`, `place`). Drops are a new *kind of action*, not a placement after a move. |
| Win condition | checkmate (`check: 'next'`); king capture (`check: 'none'`); hill; N checks; points; timeline majority | Material-count goals (Antichess, Horde, Extinction) clash with branching, which **copies** pieces into every new timeline: count only the present slice (latest boards of active timelines). |
| Turn structure | alternating present (standard); simultaneous (Diplomacy-style) | Simultaneous turns would replace "the present's owner moves", the core's central rule. |
| Pieces | standard; 5D fairy (unicorn, dragon, princess, brawn, common king, royal queen); new (hawk, elephant, archbishop, chancellor, duck) | The JS core only has p n b r q k (+ the neutral duck). Rule variants on non-Standard positions need the 5D fairy pieces added there first. |

### 1.3 How the site should present them

**Where each class lives**

- **Positions (A)**: the existing grouped `VariantPicker` (Standard / Simple / Small / ... ), in
  Play, Analysis and the editor. Unchanged. A Chess960 group, if added, goes here.
- **Display modes (B)**: not a variant at all in the picker, but a *game option* on the
  create-game / play-vs-Kairos dialog ("Blindfold: off / pieces hidden / present only"), plus a
  "peek" toggle during the game for casual games. Lichess keeps blindfold in preferences and as a
  per-game toggle; we do the same. Rated games: same rating pool as the position (the game is a
  standard game).
- **Play formats (C)**: a "Format" row on the create-game dialog (Normal / Hand and Brain /
  Consultation), with seat slots ("Brain: you / Kairos / invite", "Hand: ..."). Unrated.
- **Rule variants (D)**: a separate **"Rule variants"** section, a grid of cards (name, one-line
  rule, badges, "How to play" link) on the Play page, next to the position picker and not inside
  it. Each opens its own page (`#/4p` exists; generic `#/v/<id>` for the rest) with the core's
  board view. Each rule variant has its own rating pool when online rating comes.

**Badges** (shown on cards and on the game header):

| Badge | Meaning | Who gets it |
| --- | --- | --- |
| **Engine** | Kairos plays and analyses it | A, B, C |
| **Online** | Playable online against people, with server-side legality (the server imports the same JS core / engine) | everything that is checked on the server |
| **Hot-seat** | Pass-and-play on one device | all of D; C (Hand and Brain) |
| **Hidden info** | Each player sees a different board. Online: server sends per-seat views. Hot-seat: privacy screen between turns | Fog, Kriegspiel |
| **4 players** / **Teams** | Seat count / partnership | 4-player FFA, Teams, Bughouse |
| **Placement** | A turn has an extra input step (duck, gating, drop) | Duck, Seirawan, Crazyhouse |
| **Beta** | Rules may still change | every new D variant for its first weeks |

**Analysis**: positions get full Kairos analysis. Rule variants get a board-only analysis
(replay, legal moves from the core, branches, no evaluation) until an engine exists. Display
modes never apply in Analysis (analysis is always the full view).

### 1.4 What each class needs from the code

| Class | Engine | JS core | Renderer | Server |
| --- | --- | --- | --- | --- |
| A. Positions | A `VariantSetup` string in `variants.rs` (and the site's variant list) | nothing | nothing | nothing |
| B. Display | nothing | nothing | a predicate per square, `showPiece(l, v, x, y)`, and per board, `showBoard(l, v)`; move input by click (squares stay clickable) or typed 5D notation | nothing (the server keeps sending the full game: the human hid it from themselves) |
| C. Formats | nothing for "Kairos as brain" (take the piece kind of its best turn); a **root action filter** (`allowed(action)`) for "Kairos as hand" | nothing (formats run on the standard rules) | brain prompt (kind picker), hand-side highlight of allowed pieces | seat → controller map, a brain-announcement message |
| D. Rules | none now; per variant later (see catalogue) | a ruleset + hooks (existing: `afterMove`, `placeOptions`, `place`, `passable`, `visibility`, `check: 'none'`; proposed below) | renderer support for new piece kinds and placement prompts; fog mask from `visibility` | run the core for legality; per-seat projection for hidden info |

**Hooks this catalogue would add to the core** (each one shared by several variants):

| Proposed hook | Purpose | Used by |
| --- | --- | --- |
| `extraActions(st, seat, l, v)` → actions | Actions that are not piece moves: drops, gating | Crazyhouse, Bughouse, Seirawan, Setup |
| `onCapture(st, board, sq, piece, m)` | Side effects of a capture on the board the capture made | Atomic (blast), Crazyhouse (to hand), Koedem |
| `filterAction(st, m)` → bool | Rule out moves the standard generator makes | Limited multiverse, Travel tokens, Anchored kings, Racing Kings (no checks), Knight Relay (knights don't capture) |
| `filterTurn(st, turn)` → bool | Whole-turn constraints | Antichess (forced captures), Hand and Brain (format) |
| `onSubmit(st)` → result \| null | Win conditions checked once a turn is submitted | King of the Hill, N-check, Racing Kings, Multiverse Conquest |
| `royalThreat(st, seat)` | Replace "a royal is attacked" when check means something else | Atomic with check |
| `pieces` table on the ruleset | Movement of new pieces as 4D vector sets / riders | Seirawan, Capablanca, Gothic; the 5D fairy pieces |

---

## 2. Catalogue

Scores: **Fun** and **Novelty in 5D** (does 5D add something that 2D chess doesn't have?) out of
5; **Cost** S/M/L on the JS core; **Engine** = could Kairos support it later, and roughly how.
Verdicts: **Building** (in progress), **Next**, **Later**, **Skip**.

### 2.1 Summary table

| Variant | Class | Fun | Novelty | Cost | Engine later | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| 4-player FFA / Teams | D | 4 | 4 | L | Hard (N-player search) | Building |
| Duck 5D | D | 4 | 4 | M | Medium (placement = extra plies) | Building |
| Fog of war 5D | D (hidden) | 4 | 4 | M | Needs a fog-aware bot | Building (human vs human) |
| Blindfold | B | 3 | 2 | S | Yes now | Building |
| Present-only (Amnesia) | B | 3 | 4 | S | Yes now | Next |
| Hand and Brain | C | 4 | 3 | S | Yes now (as brain), S-M (as hand) | Next |
| King of the Hill 5D | D | 3 | 3 | S | Easy | Next |
| N-check (3/5-check) | D | 3 | 3 | S | Easy | Next |
| Atomic 5D | D | 5 | 5 | M | Medium | Next |
| Crazyhouse 5D | D | 5 | 5 | L | Hard | Next |
| Limited multiverse (switches) | D | 3 | 4 | S | Easy (movegen filter) | Next |
| Multiverse Conquest (timeline-scoped kings) | D | 4 | 5 | M | Medium | Later (soon) |
| Chess960 / Fischer random 5D | A | 3 | 2 | S | Easy (960 castling) | Later (cheap) |
| Travel tokens / anchored kings | D | 3 | 4 | S | Easy | Later (as switches) |
| Torpedo | D | 2 | 1 | S | Easy | Skip |
| Antichess / Giveaway | D | 3 | 3 | M | Medium | Later |
| Racing Kings | D | 2 | 2 | S | Easy | Skip |
| Horde | A+D | 2 | 2 | M | Medium | Skip |
| Bughouse 5D | D (4 seats, 2 games) | 4 | 3 | L | Hard | Later (after Crazyhouse) |
| Koedem | D | 2 | 2 | L | Hard | Skip |
| Seirawan (S-chess) | D | 3 | 3 | M | Medium | Later |
| Capablanca / Gothic | A+D | 2 | 2 | M | Hard (10×8 boards) | Skip |
| Knight Relay | D | 3 | 4 | M | Medium | Later |
| Spell chess | D | 3 | 4 | M | Medium | Later |
| Setup chess | A+D | 3 | 2 | M | Easy for play, setup phase in UI | Later |
| Extinction | D | 2 | 2 | S | Easy | Skip |
| Kriegspiel | D (hidden) | 3 | 3 | M | Needs a bot | Skip (Fog covers it) |
| Simultaneous turns | D | 4 | 5 | L+ | Hard | Skip for now |

### 2.2 Display modes and formats (Kairos-compatible)

**Blindfold** (B). Lichess and chess.com both have it as a mode
([chess.com variants](https://support.chess.com/en/collections/6767818-variants)).
- *5D*: draw the boards, timeline arrows, the present line and coordinates; hide the pieces. Levels:
  *Pieces hidden* (empty boards), *Blind pieces* (discs without kind or colour: you see where
  things are but not what), *Peek* (hold a key to see, counted in the game record for honesty).
  Move input: click from-square / to-square (the core / engine says if it is legal; an illegal
  attempt just shakes) or typed 5D notation.
- *Edge cases*: the move list must stay complete and readable (the only source of truth). Check
  is still announced (it is announced in the standard rules). Hard: 5D blindfold over many
  timelines is brutal; suggest it for Small / Very Small positions in the dialog.
- *Fun*: 3, a training tool and a stream gimmick. *Cost*: S (renderer predicate). **Building.**

**Present-only ("Amnesia")** (B, new, 5D-native). Past boards are drawn as blank frames: you see
only the playable boards. You must remember history to see time-travel attacks and branch
options. Fair against Kairos for the same reason as blindfold (move list complete, voluntary).
*Fun* 3, *Novelty* 4 (only exists with time), *Cost* S (same predicate, per board).
**Next**, as a second blindfold level.

**Hand and Brain** (C). A team of two: the brain names a piece kind, the hand plays a move with
that kind (chess.com and lichess run it as a stream / club format).
- *5D*: a turn has several actions (one per present board, plus optional ones). Rule: the brain
  names **one kind per turn**; every action of the turn must use that kind *where the kind has a
  legal action on that board*; boards where it has none are free. If no legal turn satisfies the
  constraint (e.g. check must be answered by another kind), the constraint is lifted for that turn
  and the UI says so. The constraint is checked with the standard legal-turn search plus a turn
  filter.
- *Kairos*: as **brain**, search normally and announce the kind of its best turn's first action
  (no engine change). As **hand**, it needs a root action filter (only actions of the named kind),
  a small API addition. As opponent: any team vs Kairos.
- *Fun* 4 (social, streams; "Kairos brain + human hand" is a great teaching mode). *Cost* S.
  **Next.**

**Consultation / Vote**: two or more people per side, propose and vote. Needs only seat → many
controllers. Later, together with Hand and Brain's seat model.

### 2.3 Rule variants already being built

**4-player 5D** (FFA with points, Teams). Rules in `docs/design/four_player_5d.md`.
4-player chess is chess.com's most popular variant
([Wikipedia](https://en.wikipedia.org/wiki/Four-player_chess)). Engine: N-player search
(paranoid / max-n) over a 14×14 cross, a separate project. **Building.**

**Duck 5D**. chess.com: after each move, move the duck; no check, capture the king
([chess.com news](https://www.chess.com/news/view/chesscom-launches-duck-seirawan-setup-chess)).
- *5D*: a duck on every board a move creates, so a time travel places two ducks (the board left
  and the board arrived on / the new timeline's first board). Past boards keep their duck. The
  duck blocks on every axis (a rook's time-travel line is blocked by a duck on the target square
  of a past board). Implemented with `afterMove` + `placeOptions` + `place` + `passable`.
- *Engine*: placements are extra plies; branching factor × ~60 per created board. Possible later
  with a duck-specific move order (duck to the square that blocks the strongest threat).
  **Building.**

**Fog of war 5D**. chess.com: you see only your pieces and the squares they can move to; capture
the king wins
([chess.com variants](https://support.chess.com/en/collections/6767818-variants)).
- *5D*: board vision on every board, multiverse vision (travel targets) from the current
  position; past boards keep the view they had (`variants/fog/ruleset.js`). The existence of
  timelines and the present is public (you must know when it is your turn).
- *Fairness*: human vs human only (see 1.1). Online needs per-seat projection on the server.
  **Building (hot-seat with privacy screen; online after the server projection).**

### 2.4 Lichess variants
([lichess variants](https://lichess.org/variant))

**Atomic**. A capture explodes the capturing piece and every non-pawn piece adjacent to the
capture square; blowing up the enemy king wins; kings can't capture
([lichess atomic](https://lichess.org/variant/atomic)).
- *5D*: the blast happens on **the board the capture creates** (the new latest board, or the
  first board of the new timeline for a time-travel capture), in its 3×3 neighbourhood. It must not
  reach into other boards: past boards are immutable, and a 4D blast (3×3×3×3) would have to edit
  them. Choose spatial-only; it is also readable. Consequence: a time-travel capture creates a
  timeline whose first board is a crater, which is very 5D. A queen that travels back and captures
  next to the past king's square creates a timeline where that king is gone: instant win, so the
  defender must watch the past too.
- *Edge cases*: kings adjacent on the same board can't be exploded by each other (the lichess
  rule); kings adjacent across boards (one step in T or L) don't protect each other, since the
  blast doesn't cross boards. Your own king in the blast makes the move illegal. Pawns are immune
  to the blast but die if they are the capturer/captured.
- *Rules choice*: v1 with `check: 'none'` (explode or capture the king to win), like Duck and Fog:
  needs only `onCapture`. v2 with real atomic check (`royalThreat`: your king is in check if a
  capture somewhere would blow it up) is the lichess rule but costs a different attack test in the
  legal-turn search.
- *Fun* 5, *Novelty* 5 (craters in timelines, killing a king in the past), *Cost* M.
  *Engine*: medium. The move generator only changes at captures; the blast is a make/unmake
  side effect; the NNUE would need retraining. **Next.**

**Crazyhouse**. Captured pieces change sides and go to your hand; on your turn you may drop one
instead of moving ([lichess crazyhouse](https://lichess.org/variant/crazyhouse)).
- *5D*: **one hand per player for the whole multiverse** (a piece captured on L+2 can be dropped
  on L−1). A drop is an *action* on one board you may move on: it uses that board's action and
  makes its next board, like a move. The 5D twist: **dropping onto a past board of your colour**
  (any board you could time-travel to) branches a new timeline: "drop into history". v1 allows
  drops only on playable boards; offer past drops as the spicier "Crazyhouse+" switch after
  testing.
- *Edge cases*: branching copies pieces, so captures (and hands) grow faster than in 2D, so watch
  for drop-spam stalemates of the position. Promoted pawns revert to pawns in hand (the core has
  the `pr` flag). No pawn drops on the first/last rank. Drops may give check and mate. With
  `check: 'next'`, blocking a check by a drop must be in the legal-turn search: drops multiply the
  branching (kinds × empty squares × boards), and the core assumes a turn is legal once
  `SEARCH_BUDGET` is spent, a real correctness risk for "is it mate?". Either raise the budget
  for drop variants or search drops only on squares between attacker and king (as chess engines
  do for check evasions).
- *Hooks*: `onCapture` (to hand), `extraActions` (drops), hand in the state, and a hand UI.
- *Fun* 5, *Novelty* 5, *Cost* L. *Engine*: hard but natural: pockets in the position and hash,
  drop generation, NNUE input for the hand. **Next** (start after Atomic; the drop action is the
  base for Bughouse and Seirawan).

**King of the Hill**. A king on d4/e4/d5/e5 wins ([lichess KotH](https://lichess.org/variant/kingOfTheHill)).
- *5D*: any of your kings on a central square of a playable board. Time travel breaks the 2D
  balance: a king one 4D step away (e.g. e3 on T5 → e4 on T4) reaches the hill by **travelling
  into the past**, creating a timeline whose first board already has it on the hill. So use
  **"hold the hill"**: you win if a king of yours is on the hill when your next turn starts (the
  opponent had one turn to dislodge or mate it). Branching copies kings, so many kings can race;
  that's the fun part.
- *Hooks*: `onSubmit`. *Fun* 3, *Novelty* 3, *Cost* S. *Engine*: easy (terminal test + eval term).
  **Next** (bundle with N-check as a "win condition pack").

**Three-check** ([lichess three-check](https://lichess.org/variant/threeCheck); also chess.com 3-Check).
- *5D*: a check is counted **once per turn** that ends with any enemy royal attacked, however many
  royals or attackers (counting every attacked king would end games in one turn after a travel
  fork). Make N a setting: 3 as in chess, 5 suggested for 5D, where travel checks come easily.
- *Hooks*: `onSubmit` + a counter in the state. *Fun* 3, *Cost* S, *Engine*: easy. **Next**
  (same pack).

**Antichess / Giveaway** (captures forced, lose all pieces to win;
[lichess antichess](https://lichess.org/variant/antichess); chess.com Giveaway).
- *5D*: forced capture per **turn**: if any capture is available among your actions, the turn must
  contain one (forcing a capture on every board is too strong and ill-defined with optional
  boards). A forced capture via time travel forces a branch, so the opponent can make you open
  timelines. "Lose all your pieces" counts only the present slice (branching copies pieces). King
  isn't royal (`check: 'none'`).
- *Fun* 3 (chaotic), *Cost* M (`filterTurn`), *Engine*: medium. **Later.**

**Racing Kings** (no checks allowed, race the king to rank 8;
[lichess racing kings](https://lichess.org/variant/racingKings)). In 5D the king's travels don't
get it closer to rank 8 (time moves are free of rank), so it's 2D racing with distractions.
*Fun* 2. **Skip.**

**Horde** (36 white pawns vs an army; [lichess horde](https://lichess.org/variant/horde)). 5D pawns
can't move back in time (only capture across it), so the horde barely branches, and "capture
every pawn" fights the copying of branches. *Fun* 2. **Skip.**

**Chess960** (random back rank; [lichess 960](https://lichess.org/variant/chess960)).
- *5D*: a position (class A): 960 setups for the Standard 8×8, same for both sides. Only castling
  needs the 960 rule (king and rook to the c/g and d/f files), in Kairos and the JS core, or ship
  "960, no castling" first, which needs nothing new. 5D openings are dominated by known lines
  (Kairos has an opening book); 960 breaks that.
- *Fun* 3, *Novelty* 2, *Cost* S, *Engine*: yes (setup strings + 960 castling). **Later (cheap,
  any time)**: a nice "Engine" item alongside the rule variants.

### 2.5 chess.com variants
([chess.com variant help](https://support.chess.com/en/collections/6767818-variants))

**Bughouse** (2v2 on two boards, captured pieces go to your partner). In 5D: two 5D games side
by side, partners passing captures. 5D turns vary hugely in length (one action vs ten), so the
two games' tempo drifts; clocks decide everything. Needs Crazyhouse's drops plus a two-game page
and four online seats. *Fun* 4, *Cost* L. **Later (after Crazyhouse).**

**Koedem**: a bughouse variant in which kings can be captured and are handed to the partner
(rules from a club PDF:
[Koedem rules](http://schachclub-oetigheim.de/wp-content/uploads/2016/04/Koedem-rules.pdf); we
couldn't find a current official rule set). All of Bughouse's cost, plus royal bookkeeping across
two multiverses. **Skip.**

**Torpedo** (pawns may always move two squares; en passant follows;
[chess.com Torpedo](https://support.chess.com/en/articles/8705335-what-is-torpedo-chess)).
In 5D: spatial double steps only (pawn moves across timelines stay single). Small change, small
effect. *Fun* 2. **Skip** (or a switch, if switches exist).

**Seirawan (S-chess)**: hawk (B+N) and elephant (R+N) in hand, gated onto the square a back-rank
piece leaves on its first move
([chess.com news](https://www.chess.com/news/view/chesscom-launches-duck-seirawan-setup-chess)).
- *5D*: the gating state belongs to **the board history**, not to the player: store "hawk/elephant
  still in hand" on each board, so a branch copies it (each timeline has its own gating
  rights, consistent with how castling rights work). Gating after a time travel: the departure
  board's new board has the vacated square, so you can gate there. The 4D hawk = 4D bishop + 4D
  knight.
- *Fun* 3, *Cost* M (`extraActions` for gating as a placement after a move; new pieces).
  **Later**, after the `pieces` table exists.

**Capablanca / Gothic** (10×8 with archbishop and chancellor; see
[List of chess variants](https://en.wikipedia.org/wiki/List_of_chess_variants)). The JS core can
draw any width; Kairos is 8×8. 5D already has its own fairy pieces (princess, unicorn, dragon,
brawn) that do the "new pieces" job in 5D's own terms. **Skip.**

**Knight Relay** (a piece defended by a friendly knight may also move like a knight; knights
neither capture nor are captured; see
[List of chess variants](https://en.wikipedia.org/wiki/List_of_chess_variants)).
- *5D*: "defended" is 4D: a knight on another board (one T step back, one L over) relays knight
  moves, so pieces get time-travel jumps they normally lack (a relayed pawn can jump to the past).
  Very 5D, but one more invisible relation on top of 5D's attack web is hard to read; needs a
  renderer overlay of relay links.
- *Fun* 3, *Novelty* 4, *Cost* M (`filterAction` + extra moves from relay). **Later.**

**Spell chess** (2 jump and 5 freeze spells; a freeze locks a 3×3 area for a while; per the
[chess.com tier list](https://www.chess.com/blog/chococaramelpawn/i-played-every-chess-variant-chess-variants-tier-list)).
- *5D*: a freeze could be a 3×3 on one timeline's next boards (it "follows" the timeline forward),
  or a **4D freeze** (3×3 on the boards of three adjacent timelines). Lots of design and UI.
  **Later.**

**Setup chess** (each side spends 39 points of material on its first three ranks; same news
link). A setup phase before a standard game, which Kairos then plays normally (A + a UI
phase). Interesting for 5D because Very Small / Small positions are solved-feeling. **Later.**

**Capture Anything / Sideways pawns / No castling**: trivial switches with little play value in
5D (no-castling is a position-level flag Kairos could do). **Skip** (no-castling: maybe a
position).

**Extinction** (lose when you lose all of any one kind;
[Wikipedia](https://en.wikipedia.org/wiki/Extinction_chess)). Branching copies every kind into
each new timeline, so "all of a kind" must be the present slice; then it is a material goal on
the slice. Little 5D flavour. **Skip.**

**Kriegspiel** (an umpire answers "legal / illegal", announces checks and captures;
[Wikipedia](https://en.wikipedia.org/wiki/Kriegspiel_(chess))). Fog of war does the same job
with a better UI. **Skip.**

### 2.6 5D-native ideas

**Limited multiverse (rule switches)**. Caps that keep the multiverse small:
- *Timeline cap*: each side may create at most K timelines (K = 1, 2, 3); a travel that would
  branch past the cap is illegal (moves onto existing timelines stay legal).
- *Travel depth*: travel at most D turns into the past.
- *Anchored kings*: kings move only within their board (no T or L steps).
- *Why*: the many-timeline middlegame is where newcomers drown (and where Kairos is slowest).
  "Timelines ≤ 2, depth ≤ 2" is a natural **learning mode**; "Anchored kings" removes sudden
  king escapes into the past and makes mating patterns readable.
- *Cost* S (`filterAction`). *Engine*: easy, a movegen filter plus the cap in the position
  (Kairos already tracks timelines per side): **the cheapest rule variant to give an engine**.
  *Fun* 3, *Novelty* 4. **Next.**

**Travel tokens ("chronotons")**: each player has N time travels per game (moves that change T,
or only branching moves). A resource fight: spend the travel to fork, or keep it as a defence.
State: one counter per player (global, not per timeline). *Cost* S, *Engine*: easy (counter in
hash). **Later**, as a switch next to the caps.

**Multiverse Conquest (timeline-scoped kings)**. No check. Capturing the enemy king *on a
timeline* conquers that timeline: it is frozen (no one moves on it, it leaves the active range and
the present) and counts as a point for the conqueror. Win: the opponent has no un-conquered
timeline, or a majority of conquered timelines when the game ends by agreement / turn limit.
- *5D twists*: travel into a conquered timeline's **past** still works and creates a new timeline
  in which that king is alive again: a "rescue" by branching. Kings are no longer one fragile
  game-ending piece but a per-timeline objective, which turns the many-timeline game into a war
  over territory instead of a mate hunt.
- *Edge cases*: activation counts (an inactive conquered timeline must not count for the active
  range); a turn may conquer several timelines; the last king standing ends it.
- *Cost* M (a timeline state flag, `activeRange`/`presentV` skipping frozen lines, `onSubmit`).
  *Engine*: medium (the present rule changes). *Fun* 4, *Novelty* 5. **Later (soon)**, a strong
  #6/#7 candidate; also a natural scoring mode for 4-player.

**Simultaneous turns**: both players submit their turns at once; conflicts (two pieces into one
square, moves on the same timeline) resolved Diplomacy-style, as in 5D Diplomacy
([GitHub](https://github.com/Oliveriver/5d-diplomacy-with-multiverse-time-travel)). It replaces
the present-owner rule, the heart of the core, and needs an adjudicator. *Novelty* 5, *Cost* L+.
**Skip for now.**

**True time travel (no branching, the past is rewritten)**: changes ripple forward; consistency
(paradox) rules are an open research problem and no clean rule set is known. **Skip.**

**Infinite board / dimensions** (Steam thread above): checkmate becomes impossible without
limits, as the thread's replies note. **Skip.**

### 2.7 Composition

Rulesets are config + hooks, so some variants combine for free, and the site should allow the
safe pairs instead of building each one: Duck × 4-player (afterMove is per created board), Fog ×
4-player Teams, the Limited-multiverse switches × anything, N-check × any `check: 'next'`
variant. Unsafe pairs: anything with two hooks that both edit created boards (Atomic × Duck: does
the blast kill the duck? Decide per pair or forbid).

---

## 3. Ranking: the next six

Beyond what is being built (4-player, Duck, Fog, Blindfold):

1. **Hand and Brain** (format): rules unchanged so Kairos plays it today (as opponent or brain);
   cheap, social, great for streams and teaching.
2. **Win-condition pack: King of the Hill ("hold the hill") + N-check**: one `onSubmit` hook,
   small rules, easy for Kairos later; time travel makes both play differently from 2D.
3. **Atomic 5D**: the most 5D-novel cheap rule change (craters in new timelines, killing a king in
   the past); v1 with king capture needs only `onCapture`.
4. **Limited multiverse switches** (timeline cap, travel depth, anchored kings): a learning mode
   for newcomers and the easiest rule variant to put into Kairos.
5. **Crazyhouse 5D**: the most fun on paper ("drop into history" later), and its drop action
   unlocks Bughouse and Seirawan; the cost is the legal-turn search with drops.
6. **Multiverse Conquest**: the best 5D-native idea: kings per timeline turn the multiverse into
   territory; it also gives 4-player a scoring mode.

Cheap side item, any time: **Chess960 5D** as a position group (no-castling first, 960 castling in
Kairos after) and **Present-only** as a second blindfold level.
