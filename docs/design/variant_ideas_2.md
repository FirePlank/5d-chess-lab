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

## The shortlist (build in this order)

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
| 1 | Return to Origin | 4 | 5 | S | no (shared ruleset) |
| 2 | Wormholes | 4 | 5 | S-M | no |
| 3 | Time Debt | 3 | 4 | S | the clock charge in the turn RPC |
| 4 | Fading Memory | 3 | 4 | S | no |
| 5 | Multiverse Conquest | 4 | 5 | M | no |
| 6 | Grandfather's Rule | 5 | 5 | L | no |
| 7 | Echo Chess | 3 | 4 | M | no |
| 8 | Convergence | 3 | 4 | M | no |
| 9 | Veterans | 3 | 3 | M | no |
| 10 | Antimatter Timelines | 3 | 5 | M | no |
| 11 | Temporal Storm | 3 | 3 | M | a seed in the game row |
| 12 | Shop Chess | 3 | 3 | L | no |

**Suggested first batch:** Return to Origin, Wormholes and Fading Memory: each is one hook, none
needs engine work, and all three push players *into* the time dimension instead of away from it.
Then Multiverse Conquest and Time Debt. Grandfather's Rule is the one with the most potential and
the most risk, so prototype it on the analysis board first.
