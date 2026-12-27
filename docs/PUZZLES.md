# Puzzles

The puzzles are positions from Kairos's own games (its SPRT matches), found and checked by
`puzzlegen` in the engine repo (`src/bin/puzzlegen.rs`) and loaded into `public.puzzles` by
migrations (`scripts/puzzles_sql.py`). The page is `static/js/puzzles.js`; the database
functions (`puzzle_next`, `puzzle_round`, ...) rate players and puzzles with Glicko-2.

## After a mistake (2026-12-24)

- A wrong action stays on the board with the reply that beats it and a sentence on why, until
  *Try again*. The first one loses the puzzle, as on lichess.
- An action that keeps the result but is not the best costs nothing: a mate at most two actions
  longer than the puzzle's (`SLOWER_MATE`), or, where the puzzle does not end in mate, a position
  still won (or held) by puzzlegen's thresholds. Kairos decides in up to 1.5 seconds.
- *Practise your mistakes* gives the puzzles lost at first, the longest untouched first, until each
  is solved without a hint. Ratings do not change.
- Players can like or dislike a puzzle they have played. Admins see the disliked ones at the
  bottom of the themes page.

## Checkmate means checkmate (2026-12-27)

A mate in one accepted its key move alone, which only forced mate a turn later. The generator had
marked the step "any action with the key moves is right" from a list of actions cut off at 4,096,
and the page never looked whether the last step mates. 162 puzzles were judged so; random other
moves beside the key moves found an accepted action that does not mate in 84.

- **The end is a checkmate.** Key moves that only force mate soon are right, and the puzzle goes on
  until the mate. Key moves that still win are never a mistake.
- **Other steps:** key moves with other side moves than the puzzle's are checked by Kairos; only a
  clear loss of the result counts as wrong.
- **The generator** claims "keys" only when it tried every action with them.
- **Ratings:** such a step is rated by its easiest checkmate, or by the key moves and the mate they
  force, whichever is easier. A move is filler only if the action mates without it. 280 puzzles
  changed.

lichess drops a mate in one when another move also clearly wins. Ours are kept: at least 238 of 360
sampled one-turn checkmates have such a move, and they are most of the beginner puzzles.

## Third rating (2026-12-24)

A player pointed at a mate in one rated 600 that takes a rook check, a knight sent back in time in
the same turn, and a check across two timelines from a piece that did not move. Two causes:

- **A bug.** A step any checkmate solves stores no key moves, and the rating read travel and
  combinations from the key moves: 1,551 of 2,573 puzzles had such a step. They also lacked the
  travel themes (428 puzzles).
- **The wrong measure.** Finding a move was measured only by Kairos's search effort. A search tries
  every travel; people do not.

Now every solver step is measured from its answer (`Sight` in puzzlegen; the easiest checkmate where
any is right): travel, moves that must work together, no check on the king's own board, how far the
checks come from, boards and timelines to read, checkmates that look right and fail, how few mates
there are. The hardest step counts in full, the others in part, with a smaller share for search
effort and for how late the idea pays off.

The weights are fitted (`scripts/puzzles/fit_rating.py`, engine repo) on 285 rated rounds and on the
225 checkmates in one that people had in 9,900 turns of real games. They found 43%: 73% when the
board itself looks like checkmate, 34% when the check comes only from another board, 25% when it
takes a new timeline. On results held out of the fit it predicts puzzles better than the second
edition (log loss 0.633 against 0.656), real games slightly worse (0.564 against 0.537). The data is
thin: the weights stay close to their starting values, and are worth refitting with more rounds.

Median 1250 to 1060, highest 3200 to 2450. Players' ratings were not changed.

## Second edition (2026-12-20)

Feedback was that the jump from the tutorial to the puzzles was too big: even the lowest-rated
puzzles were not easy for a beginner. Two reasons stood out.

- **The easy end was not easy.** The site's 299 rated rounds were solved about half the time at
  every rating; the ratings barely predicted anything. The lowest puzzles were mostly one-action
  puzzles across several boards, not the single-board mates a tutorial graduate can read.
- **A one-action puzzle stops before its point.** The line stops where the solver's next move is
  no longer the only one. So a puzzle whose move is easy to guess, but whose idea pays off five
  actions later, was rated by its move alone, and the player never saw why it works.

What changed:

1. **Beginner puzzles.** Almost every engine game ends in checkmate. The final mates on at most
   three timelines are now puzzles too (any mating action is right). A mate in one on a single
   board rates 400.
2. **The idea.** For every puzzle `puzzlegen --enrich` follows the line, and Kairos's line past it,
   until the idea pays off: a checkmate, or material won (the solver's lead up by 250 or more with
   the solver to move again). That line is stored as `continuation` and its kind as `payoff`.
   After a puzzle, *See how it goes on* (or I) plays it on the board, in grey italics in the move
   list, with a line saying what it wins.
3. **A new rating** (`rating` in puzzlegen), from what a person meets solving it:
   - *5D literacy* (as before): boards to play in one turn, timelines to read, an answer that
     travels or branches, checks and mates from another board, multi-board key actions.
   - *Finding the moves:* the node budget a fresh search needs before it plays a step's key moves
     (250, 1k, 4k, ... 256k), for the hardest step and less for the others. Kairos's order puts
     checks and captures first, as people look at them first; a quiet move or an unlikely travel
     needs more.
   - *Seeing the idea:* 45 points for every action until the payoff, 520 when no mate or
     material comes within eight actions of Kairos's line.
   - A quiet key move, a sacrifice, a fork.
4. **Newcomers start easy.** A new player's puzzle rating starts at 1000 (was 1500), and the first
   six rated rounds aim at no more than 500, 600, ... 1000, whatever the rating says. A
   player's Glicko deviation starts at, and stays within, 350 (it was 500), so a first miss
   costs about 290 points instead of 565. Only settled players (deviation 230 or less) move puzzle
   ratings, as on lichess, and a puzzle's deviation is capped at 150. The page shows the rating
   a puzzle was served at, not the rating after the round.
5. **The old puzzles were checked again** with Kairos 2.3.0 (`puzzlegen --audit`, 1.5M nodes a
   search): those whose answer no longer wins, or that now have a second idea, were removed. The
   rest were re-rated; as in the first re-rating, each rating moved by as much as its initial
   rating, so what its plays taught is kept.
6. **New puzzles** from the SPRT games since the first edition, sampled evenly over the files and
   the sources, and **no repeats**: a puzzle with the same side, the same first key moves and the
   same boards under them as another (new or on the site) is dropped.

### The run

- Games: 3.79M games in 544 SPRT game files since the first edition. 12,000 candidates were
  sampled (3,000 a source) and searched, giving 1,901 puzzles. 13 repeated each other or one of
  the site's. 1,888 went to the export, and 1,556 passed its deep check. The 332 that
  failed had a second winning idea.
- The site's 1,259 were audited:
  - 999 still hold.
  - 14 now accept fewer answers, and 4 timed out. These were kept.
  - 238 now have a second idea and 4 no longer win. These 242 were removed (their rounds go with
    them).
- After the update the site has 2,573 puzzles:

  | Rating    | Puzzles | Mean solution actions |
  |-----------|---------|-----------------------|
  | 400–799   | 390     | 1.2                   |
  | 800–1199  | 804     | 1.6                   |
  | 1200–1599 | 511     | 2.6                   |
  | 1600–1999 | 344     | 3.2                   |
  | 2000–2399 | 304     | 3.4                   |
  | 2400+     | 220     | 3.3                   |

  Payoffs: 1,852 mate, 615 material, 80 save, and 26 none.
- On the 299 rounds played before this edition, the new ratings predict the results slightly
  better than the old ones. Log loss: 205.7 old, 204.4 new.

## Making them

In the engine repo (build `cargo build --release --bin puzzlegen`):

```
puzzlegen --games-list files.txt --out mined.jsonl --final-mates --per-game 2 --max-cands 3000
python dedup.py mined.jsonl site_now.jsonl unique.jsonl
puzzlegen --out unique.jsonl --export site.jsonl --deep-nodes 1500000
python prep_enrich.py site.jsonl unique.jsonl enrich_in.jsonl
puzzlegen --out enrich_in.jsonl --enrich enriched.jsonl
puzzlegen --audit site_now.jsonl audit.jsonl --deep-nodes 1500000
python make_sql.py enriched_old.jsonl audit.jsonl enriched.jsonl <lab dir>
```

`site_now.jsonl` is the site's table (read-only query), one puzzle a line. The Python scripts are
in the engine repo's `scripts/puzzles/`. The run's data was kept in `games/puzzles2/`. The export runs after the dedup and
the enrichment after the export, so the continuation starts at the site's (trimmed) line end.
