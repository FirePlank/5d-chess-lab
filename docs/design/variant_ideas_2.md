# Variant ideas, second round (2026-12-20)

King of the Hill 5D was removed: nobody takes a king to the centre when any travel can punish it, so the
game played like plain 5D. That says what makes a rule variant work here.

**Design rules learnt from it**

1. A good win condition *requires* time travel or makes it pay. A goal that a travel can punish (the
   hill) just gets avoided.
2. Prefer rules that change the multiverse itself (what a timeline is worth, what the past costs)
   over rules that only decorate the 2D board.
3. Every idea below fits the existing ruleset hooks (`filterMove`, `extraMoves`, `turnStart`,
   `afterMove`, `turnOk`, `onSubmit`, `marks`, `initVars`, `hand`; see `rule_variants.md`) unless
   it says otherwise. The server copy of the ruleset is shared, so there is no separate server work.

Sources: the earlier catalogue (`variant_catalog.md`) already has Multiverse Conquest, Knight Relay,
N-check, Seirawan, Chess960, Antichess, travel tokens and the limited-multiverse switches. Public 5D
community material is thin: one Steam thread proposes time-space en passant, longer-range time
travel and infinite dimensions
([Steam](https://steamcommunity.com/app/1349230/discussions/0/3737376621731294239)). The ideas
below are mostly our own.

Scores are out of 5. **Cost**: S is one hook and a test, M is a hook plus new state or UI, L is a new
kind of turn.

---

## Geometry variants (the Hex family)

Hex 5D showed the pattern that works: a new *shape of space* with the same time and timeline axes
on top. The core already supports it: a ruleset gives `onBoard(x, y)`, a table of direction vectors
(`geo`) and a layout (`board-hex.js` is 111 lines). So a new geometry is a ruleset file plus one
renderer, and every piece type picks up its 5D moves from the direction table. These are the
candidates, most feasible first.

### G1. Hex mashups  (Fun 4, Novelty 4, Cost S each)
Hex 5D combined with a rule variant that already exists: **Hex Atomic** (an explosion is six
neighbours wide), **Hex Crazyhouse** (drops on hexagons), **Hex Fog**, **Hex Spell**, **Hex Duck**.
The catalogue's composition rule (section 2.7) says these pairs compose when only one hook edits
created boards; Atomic plus Hex needs the blast set per geometry (a `geo.blast` list), the rest
need nothing. Cheapest way to double the variant count, and the combinations are the "crazy" part.

### G2. Cylinder 5D and Round 5D  (Fun 4, Novelty 4, Cost M)
The files wrap: a rook on h1 sees a1. Same rules otherwise, and there is no edge to hide behind.
- **Cylinder**: drawn as a strip with the seam marked; **Round**: the same rules drawn as a ring
  (4 rings x 16 sectors) with the army starting at the outer rim. Two renderers, one ruleset.
- Core change: one hook to normalise a stepped square (`geo.wrap(x, y)`), used where the core
  steps and slides; a slide stops after one full lap. Castling and pawn captures across the seam
  need a decision (pawns capture across it; castling stays on the home half).
- Edge cases: a piece attacking itself around the cylinder (a slider lapping back to its own
  square is not a move), and check along a wrapped rank.
- Stretch: **Torus** (ranks wrap too; no promotion, so pawns move sideways) and **Mobius** (the
  wrap flips the rank).
- Engine later: easy (a different step function).

### G3. Three-player Hex 5D  (Fun 5, Novelty 5, Cost M to L)
Three armies on a three-sided hexagonal board, free-for-all with points as in 4-player 5D. The Hex
lattice and direction table exist; the 4-player ruleset already has N seats, turn order, points
and elimination. Needs: the three-handed board shape (layouts vary: pick one and document it), the
third army's start and its pawn directions, and the 3-seat clocks (done for 4).
- 5D twist: three players share the multiverse, so a timeline can be a three-way front.
- Engine: none (human only, or the engine fills a seat once N-player search exists).

### G4. Cube boards: built as Actual 5D Chess (2026-12-20)
**Built** (`static/js/variants/cube/ruleset.js`, `tests/variants-cube.mjs`), with Raumschach's 5x5x5 start
and pieces that step along one to five axes. The notes below are the design as written.

Each board is a 5x5x5 cube drawn as five stacked 5x5 layers. This adds a *third spatial axis* to
the multiverse. Counting axes, as the code does (a move vector is `[x, y, t, l]`: file, rank, turn,
timeline), the 5D game has four, and a cube board would make five, so by the game's own
naming ("5D" for the four-axis game) people would call it "6D". To avoid the numbers argument
the name should not carry one. (Built as **Actual 5D Chess**: the original's "5D" was likely chosen because "4D chess" was already a known name, and for marketing; this one really has five.)
In the core a third spatial axis is a lattice trick: stack the layers in `y` with a gap row, so "up one
level" is one more fixed vector (0, h+1). Rooks gain two more axes, bishops and unicorns more
diagonals, and the 5D unicorn and dragon already exist as the extra-axis diagonals. Raumschach
(Ferdinand Maack, 1907) is the established 3D chess this builds on. (The "6D chess" thread
cited in the catalogue is a different idea: a ruleset that changes per dimension.)
- The cost is the screen: five layers per board times many boards needs a compact layered mini
  board, and the move input needs the layer visible.
- Start with the small 4x4x4 or one layer per board and add more.
- Engine: none, and a big search space.

### G5. Shogi 5D, Mini-Shogi 5D and Xiangqi 5D  (Fun 4, Novelty 4, Cost L)
A different game family in the multiverse, not a skin: drops (the Crazyhouse drop code exists),
promotion zones, the Xiangqi cannon that jumps one piece (also through time), the river that stops
elephants, the palace and the flying-general rule across boards. Mini-Shogi (5x5) is the realistic
first one: five piece types, drops and a small board keep the legal-turn search bounded.
- Piece moves are fixed vectors, so they fit the existing direction tables.

### G6. Infinite 5D  (Fun 4, Novelty 5, Cost L+)
Each timeline is an open plane with a small army (a king, a few strong pieces and some pawns).
The earlier catalogue skipped infinite boards because checkmate looked impossible, but the
Apeiron engine plays infinite chess and shows that a handful of pieces force mate. The 5D
version would reuse its ideas: a sparse piece list (not a width x height array) and a viewport.
Cross-project upside: it would be the first place Apeiron's endgame knowledge and Kairos's
multiverse meet.
- Draw risk is real, so the start army needs tuning. Prototype on the analysis board.

### G7. Shapeshifting Multiverse  (Fun 4, Novelty 5, Cost L+)
The geometry is a property of the *timeline*: the main line is a square board, but a branch made
from turn N becomes a hexagonal board (or the other way round). A piece that travels between two
shapes is carried by a fixed cell map (by file and rank index, nearest cell on the other board)
and plays with the target board's directions from then on: a rook that enters a hex timeline gains
the six edge directions. The most 5D-native geometry idea: space itself changes as you cross time.
- The risk is the cell map: it must be one stated, reversible rule.

### G8. Cube chess  (Fun 3, Novelty 5, Cost L+)
A board on the six faces of a cube (4x4 per face), pieces turning corners over the edges. Needs a
neighbour function instead of vectors, so it is a core change, not a ruleset. Moonshot.

## The rule-change shortlist (build in this order)

### 1. Return to Origin  (Fun 4, Novelty 5, Cost S)
Win by bringing your king to the start of time: the first of your kings that *lands on a turn 1
board* wins (the move is a travel back to turn 1, or a branch from it). Checkmate and king capture
still win as usual.
- The opposite of King of the Hill: the goal is only reachable by travelling, and travelling is
  exactly where the king is in danger.
- The defence is to keep the origin boards covered, or to branch so the king's arrival squares are
  attacked. Attackers can race by branching earlier than the king's trip.
- Hook: `onSubmit` (check the turn's arrival boards). One edge case: arrival on a board that is
  turn 1 of a *later* timeline (a branch cannot start at turn 1 there), so the rule is "the board
  it lands on is turn 1".
- Engine later: easy (a terminal test).

### 2. Wormholes  (Fun 4, Novelty 5, Cost S to M)
Four marked squares (one per board corner of the central 4x4, or random per game from a seeded
shuffle) are portals. A piece that ends a move on a portal is carried to the same square on the
*present* board of the next timeline up (wrapping to the lowest) and the turn continues on that
board.
- Gives every piece a one-step teleport across the timelines without a time travel, and portals
  make the multiverse feel like a map instead of a stack.
- Edge cases: the exit square is occupied (a capture, if it is an enemy; otherwise the portal move
  is not allowed); a portal move that gives check across boards; infinite portal chains (a portal
  square landing on a portal square does not chain).
- Hooks: `afterMove` plus `marks`. Preview: tint the four squares.
- Engine later: medium (a move-generation rule).

### 3. Time Debt  (Fun 3, Novelty 4, Cost S)
Moving through time costs real clock time: a travel takes `travelCost x jumpLength` seconds off the
mover's clock (say 2 s per turn jumped back, and 3 s per timeline crossed). Branching in the
distant past is possible but you pay with your clock, not with a rule.
- A live-game only variant (no clock, no cost), so it suits blitz and rapid; it is how the game
  is felt in real time: a late-game travel costs a whole minute.
- Hooks: the clock hook for a turn (`turnCharge`, new, a pure function of the turn's moves). The
  server already owns the clocks, so the charge goes in the same RPC as the turn.
- Engine later: easy (the cost is in the score, not the rules).

### 4. Fading Memory  (Fun 3, Novelty 4, Cost S)
Boards older than N turns (try N = 6) dissolve: they are greyed out, cannot be travelled to, and
pieces on them cannot move into a different time. The history only reaches a limited distance
into the past.
- A cleaner version of the "travel depth" switch from the catalogue, and it teaches the game: the
  past is only a few moves deep, so the position stays readable.
- Hook: `filterMove` (reject a travel whose target turn is older than the present minus N).
- Preview: older boards drawn faded.
- Engine later: easy.

### 5. Multiverse Conquest  (Fun 4, Novelty 5, Cost M)
Already designed in the catalogue: a king captured on a timeline conquers that timeline (it freezes
and counts), and you win by the majority of timelines. See `variant_catalog.md` section 2.6.
Worth doing next because it makes the many-timeline game a war over territory.

---

## The wild ones

### 6. Grandfather's Rule  (Fun 5, Novelty 5, Cost L)
Capturing a piece on a past board also removes its *descendants*: every copy of that piece carried
forward in later boards of the same timeline, and in the branches that came from it afterwards.
Kill a queen in the past and its future self disappears, so a surprise capture in a distant past
can wipe a piece out of the whole multiverse.
- Needs a piece identity (a lineage id) carried through each board copy. The state is small, but
  the rule search needs the descendants graph.
- The paradox cases (a branch that was made *by* a piece you later remove) must have one
  stated answer: the branch stays, the piece is gone from it.
- Engine: hard. Human-only at first. A very good streaming variant.

### 7. Echo Chess  (Fun 3, Novelty 4, Cost M)
After each of your moves, the same move is *echoed* on the neighbouring timeline's present board if
it is legal there; if not, nothing happens. You always play two boards at once, and one of
them is a free move your opponent can use as bait.
- Echoes never give check and never branch (they are simple moves), so the rule stays checkable.
- Hook: `afterMove` that appends the echo when `filterMove` allows it.
- Fun: unsolvable by memory, very chaotic.

### 8. Convergence  (Fun 3, Novelty 4, Cost M)
If two timelines ever show the *identical* board at the same turn, they merge: the lower timeline
is absorbed (its history stays, but it stops being a playable line). A player who forces a merge
costs the opponent a branch, which suits a defence that copies the attacker.
- Detection is a board-hash compare per turn: cheap.
- Edge cases: merging activates or deactivates a board for the present; the merge must be applied
  before the present is computed.

### 9. Veterans  (Fun 3, Novelty 3, Cost M)
A piece that survives a time travel gains a rank (a star). One star lets a knight move as a king
too, two let a rook jump one piece. Roguelike chess: travelling makes pieces stronger, and the
dangerous piece is the one that already travelled.
- Needs per-piece state; the board view needs a star drawn on the piece.
- Balance is the main cost: the stars need playtests.

### 10. Antimatter Timelines  (Fun 3, Novelty 5, Cost M)
Every new timeline also spawns a *mirror* timeline on the opposite side (negative index) with the
colours swapped. The mirror plays as a normal timeline for the opposite player; creating a
branch gives your opponent a free board.
- A cost for branching without a rule that forbids it. Pairs with the timeline-cap switch.
- Edge cases: the mirror is itself branchable (an unbounded chain), so mirrors do not mirror.

### 11. Temporal Storm  (Fun 3, Novelty 3, Cost M)
At the start of every fifth turn a seeded random event hits one active board: it freezes for a
turn, swaps two pieces, or removes a pawn. The seed is part of the game record, so the game
replays exactly.
- Casual, a party variant. The seed makes it fair and checkable by the server.

### 12. Shop Chess  (Fun 3, Novelty 3, Cost L)
Each active timeline pays you one coin per turn. Spend coins to drop a pawn (1), knight or bishop
(3), rook (5) or queen (9) on a free square of the board you own the move on. Time is the economy:
more timelines is more money, and the multiverse becomes an engine, not a position.
- Reuses the drops code from Crazyhouse and the hand panel. Balance: a drop cannot give check.

---

## Cheap extras (no new rules, only positions or switches)

- **Handicap positions**: knight odds, queen odds, pawn storm: pure position entries.
- **Chess960 5D**: positions group; castling first, 960 castling after.
- **N-check, Knight Relay, Seirawan, Antichess**: see the catalogue.
- **Present-only**: a second blindfold level, in the catalogue.

## Ranking

| # | Variant | Fun | Novelty | Cost | Needs a server change |
|---|---|---|---|---|---|
| G1 | Hex mashups (Atomic, Crazyhouse, Fog, Spell, Duck) | 4 | 4 | S each | no |
| G2 | Cylinder 5D and Round 5D | 4 | 4 | M | no (one core hook) |
| G3 | Three-player Hex 5D | 5 | 5 | M-L | no |
| G4 | Actual 5D Chess (3D boards), built | 5 | 5 | L | no |
| G5 | Mini-Shogi / Xiangqi 5D | 4 | 4 | L | no |
| G6 | Infinite 5D | 4 | 5 | L+ | no |
| G7 | Shapeshifting Multiverse | 4 | 5 | L+ | no |
| G8 | Cube chess | 3 | 5 | L+ | no |
| 1 | Return to Origin | 4 | 5 | S | no |
| 2 | Wormholes | 4 | 5 | S-M | no |
| 3 | Time Debt | 3 | 4 | S | clock charge in the turn RPC |
| 4 | Fading Memory | 3 | 4 | S | no |
| 5 | Multiverse Conquest | 4 | 5 | M | no |
| 6 | Grandfather's Rule | 5 | 5 | L | no |
| 7-12 | Echo, Convergence, Veterans, Antimatter, Storm, Shop | 3 | 3-5 | M-L | Storm: a seed |

**Suggested order**
1. **Hex Atomic and Hex Crazyhouse** (G1): a day each, and they look crazy on day one.
2. **Cylinder and Round 5D** (G2): one core hook buys two geometries.
3. **Return to Origin** (1) and **Wormholes** (2): the cheapest rules that pull players into time.
4. **Three-player Hex 5D** (G3): the showpiece, built on parts that already exist.
5. Then the big bets: **Actual 5D Chess** (G4, built), **Shapeshifting Multiverse** (G7) and **Infinite 5D** (G6).
   Prototype each on the analysis board before putting it in the lobby.
