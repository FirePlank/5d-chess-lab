# Game review

Kairos reviews a game the way lichess's computer analysis does: it evaluates every position of
the main line, judges each action by how much of its player's winning chances it gave away, and
sums each player's play up as accuracy and average centipawn loss. Everything runs in the
browser, on all its cores at once. The code is `static/js/review.js` (running the searches),
`static/js/review-stats.js` (judgments and statistics) and the Game review card in
`static/js/analysis.js`.

## What it looks like

On the analysis board, the **Game review** card under the move list starts a review at the
chosen level (Fast, Normal, Deep or Max; the button tooltips say how long each should take for this
game on this machine). A finished online game has **Review** next to Analysis,
which opens the game and starts it. While it runs, a progress bar counts the positions and the
results fill in as they arrive; live analysis pauses, since the review is using every core.

When it's done, as on lichess:

- **Move list.** Inaccuracies (`?!`), mistakes (`?`) and blunders (`??`) are coloured, with a
  comment under each: `(+0.3 → -1.8) Mistake. (0T5)Nf3 was best.` Clicking the best action
  plays it with the engine's line after it, as a variation. Each reviewed action's evaluation
  is the review's.
- **Graph.** The evaluation graph is the review's, taller, with a dot for each lapse in its
  colour. Hovering names the action, its score and its judgment; clicking goes there.
- **Board.** On a lapse, a green arrow shows the action that was best instead (lichess's
  colour).
- **Summary per player.** Accuracy, the number of inaccuracies, mistakes and blunders (each a
  link to that player's next one) and average centipawn loss. Below it are the level, the
  budget, the time it took, and a button to review again one level deeper.

A review is kept in the browser (localStorage, the last 40 games). Opening the same game again
(the same start and main line, from wherever) shows it at once. It stays attached to the
actions it covered, so variations can be explored freely; once the main line itself changes,
the card says so and offers to review it again.

## Judgments (after lichess)

Scores are turned into White's winning chances in [-1, 1]: `2 / (1 + e^(−0.007·cp)) − 1`
(see the win curve below; a mate is ±1). For the player who moved:

| Drop in winning chances | Judgment |
| --- | --- |
| ≥ 0.3 | Blunder `??` |
| ≥ 0.2 | Mistake `?` |
| ≥ 0.1 | Inaccuracy `?!` |

These are lila's `Advice` steps. Forced mates follow lila's `MateAdvice`:

- **Checkmate is now unavoidable.** A forced mate against the mover appeared. It is an
  inaccuracy if they were already lost (below −0.95), a mistake below −0.86, otherwise a
  blunder. Those are lila's −999 cp and −700 cp on its own scale.
- **Lost forced checkmate sequence.** The mover had a forced mate and lost it. It is an
  inaccuracy if they are still winning (above +0.95), a mistake above +0.86, otherwise a
  blunder.
- A slower mate is not judged.

Book actions are never judged. Neither is an action that **is the engine's own choice** from
the position before it: two searches of one budget can disagree a little, and the engine's own
move must not come out as an inaccuracy. Infinitechess.org's review does the same.

**Accuracy** is lichess's `AccuracyPercent`. Each action scores
`103.1668 · e^(−0.04354 · drop) − 3.1669 + 1`, where `drop` is the fall in the mover's win
percentage (0-100). It is 100 with no drop or for the engine's choice, and capped to [0, 100].
A player's accuracy is the mean of two averages of their actions: one weighted by how volatile
the game was around each action (the standard deviation of the win percentages in a window of
`clamp(positions / 10, 2, 8)`, capped to [0.5, 12]), and a harmonic mean. **Average centipawn
loss** is the mean of the mover's centipawn losses, with scores capped at ±1000 and mates
counted as ±1000.

## Running the searches

**One thread per engine, many engines.** A node limit counts the main thread's nodes only.
Lazy SMP helpers would improve each search a little but not finish it any sooner. So a review
runs a pool of single-threaded engines: every logical core but one, at most 12, each with a
16 MB hash. Each engine searches its own positions, and the speed scales with the cores. This
is how lichess's fishnet and infinitechess.org's review work too.

**Node budgets, not depth.** Every position gets the same number of nodes. In 5D a depth means
very different amounts of work from one position to another: a position with many timelines
can take a hundred times longer to reach the same depth. A node budget gives every position
the same share of the work, and fixes the total time.

**Reproducible.** The positions go out in fixed chunks of 2 consecutive positions. As
in fishnet, each chunk is searched from its last position back to its first on a cleared hash,
so a position's search finds its successor's results in the hash. Before each search, the
engine's scan for a checkmate in one is limited by count instead of by time
(`MateVerify counted`; by default an analysis spends up to a second on it). A chunk's results
therefore depend only on its own positions. The same game at the same level gives the same
review on every machine, whatever the number of engines. Only the time differs.
`tests/review.mjs` checks that a search repeats exactly.

**Safety.** A search stops at its level's time cap whatever its budget: 8 s for Fast, 20 s for
Normal, 75 s for Deep, 240 s for Max. With many timelines a node can cost a hundred times more than usual.
Some work before the search proper cannot be stopped, though. So 10 s past the cap a watchdog
ends that engine's worker, which also frees its memory, and leaves the position out.

That once mattered. On a few positions with a thousand root actions, the mate-in-one scan built
187,000 hypercuboids where its cursors could reach only 513. In the browser that took minutes
and grew one engine's memory past 1.5 GB. Engine 62f750d builds only the reachable ones, and the
position now takes 5 s at 118 MB. The watchdog stays for whatever else might stall.

A position whose search fails for another reason is retried once. Either way, a position left
out is a gap in the graph, and the actions next to it aren't judged. A refusal ends the review;
that happens when an online game is open in another tab, because the engine is off then.

## Levels and how they were chosen

The levels give each position a fixed node budget, chosen for a game of 30 positions (about
the 70th percentile of the site's games: median 23 actions, 90th percentile 42) on 7 engines,
which is an 8-core machine:

| Level | Nodes per position | Time for 30 positions | Agreement with the reference |
| --- | --- | --- | --- |
| Fast | 45,000 | about 5 s | about 0.86 |
| Normal | 125,000 | about 15 s | about 0.89 |
| Deep | 500,000 | about 70 s | about the reference itself |
| Max | 2,000,000 | about 5 minutes | about 2 plies deeper than Deep |

These were measured as shipped (chunks of 2, 7 engines, the level's time cap) on the 30 games
below. A 30-position game took 3.9 s at 35k nodes, 11.6 s at 100k and 51 s at 400k, so the
budgets were scaled up to the targets. Time is linear in the budget.

Past 40 positions the budget shrinks to keep the total at 40 positions' worth (1.8M, 5M and
18M nodes), down to a floor of about a third (15k, 45k, 150k). A long game then takes little
longer than a typical one. Machines with fewer cores take longer in proportion, and the level buttons' tooltips scale the
time to the game's length and the machine's cores. A game whose
positions have many timelines takes longer at any level, because each node costs more there.
A node budget keeps such a game's review as good as any other's rather than as short.

The level is chosen beside the Game review button, as lichess's "Analyze on your device"
dialog puts its quality setting next to its Start button. It is also in the engine settings
(the gear), next to Depth and Lines. After a review, **Review again** brings the choice back.

**How they were measured.** 395 recent site games were used (the public records). Of those
with 10 or more actions, 30 were spread evenly over their lengths, about 840 positions. Each
was reviewed one game at a time, as a player would, on 7 engines in Node (the same V8 and
WebAssembly as Chrome). The comparison was against a 500k-node review of the same games. For
each budget the table gives the share of judgments (none, inaccuracy, mistake, blunder) that
match the reference's, the share of its own lapses the reference doesn't have, the share of
the reference's lapses it misses, and the time for a 30-position game:

| Nodes | Agreement | False lapses | Missed lapses | Two classes off | 30 positions |
| --- | --- | --- | --- | --- | --- |
| 10k | 0.792 | 0.62 | 0.27 | 0.050 | 1.7 s |
| 25k | 0.837 | 0.48 | 0.28 | 0.042 | 4.1 s |
| 50k | 0.873 | 0.39 | 0.23 | 0.043 | 8.0 s |
| 100k | 0.892 | 0.30 | 0.21 | 0.031 | 18.1 s |

These times are for chunks of 4; chunks of 2 take about 15% less. Time grows linearly with
the budget, about 0.16 s per thousand nodes for a 30-position game. Quality improves slowly
past the first few tens of thousands of nodes. Below about 25k, about half of the lapses a
review finds are noise. So Fast does not go below 45k, Normal cuts its false lapses by about a third,
and Deep is about as good as the reference.

**Chunks.** At 25k nodes, chunks of 1, 2 and 4 positions agree with the reference about
equally (0.830, 0.846, 0.837). But 30 positions in chunks of 4 make 8 chunks for 7 engines, so
the last round leaves 6 engines idle: 4.1 s against 3.5 s (chunks of 2) and 3.1 s (chunks of
1). Chunks of 2 keep the hash's help at a small cost.

**The win curve.** Judgments are made on winning chances, so the review needs a curve from the
engine's score to the expected result. The engine has its own, fitted to its games against
itself: +1.00 is a 75% expected score, a slope of 0.0110 per centipawn
(`kairos::engine::REPORT_SCALE`). Lichess fits its curve to people's games, because people turn
an advantage into a win less surely than an engine. Its curve is 0.0037 per Stockfish
centipawn, so +1.00 is 59%. The two scales are not the same unit: Kairos's centipawns are a
reporting scale, not material. A slope says only how decisive +1.00 of that engine's scale
is.

The site's games were fitted the same way. That is all 289 site games with 10 or more actions
that didn't end by abandonment: 7,215 positions, each reviewed at 25k nodes, with White's result
fitted against White's score by maximum likelihood. The 90% intervals come from resampling
games (`review-calibrate.mjs fit`):

| Games | Positions | Slope | 90% interval |
| --- | --- | --- | --- |
| All | 7,215 | 0.0070 | 0.0050-0.0092 |
| People against people (18) | 339 | 0.0070 | 0.0036-0.0132 |
| Against Kairos, levels 1-3 | 1,478 | 0.0016 | 0-0.0042 |
| Against Kairos, levels 4-8 | 5,398 | 0.0136 | 0.0105-0.0187 |
| Against Kairos, the person ahead | 2,979 | 0.0000 | 0-0.0008 |
| Against Kairos, Kairos ahead | 3,897 | 0.041 | 0.029-0.062 |

Nearly all the site's games are against Kairos, and there the score means different things for
the two sides. Kairos turns its advantages into wins almost surely. People ahead against
Kairos win no more often than people behind. Kairos's weak levels give their advantages away on
purpose. The fit over all games, 0.0070, is a blend of these, not a curve of how people play.
Only the 18 games between people measure that. Their slope is also 0.0070, but its interval,
0.0036 to 0.0132, includes the engine's own 0.0110.

The review uses **0.0070** (`REVIEW_K` in `review-stats.js`) for two reasons. It is the best
estimate there is of how people convert. And on it, the steps sit clear of search noise (below).
On the engine's own curve, the noise of the engine's own choices reaches 0.086 at the 95th
percentile, too close to the 0.1 step. Near equality the steps are then a loss of about 29, 58
and 88 centipawns for an inaccuracy, a mistake and a blunder. The engine's curve would make them
18, 37 and 56; lichess's are 55, 110 and 168 of Stockfish's. **This should be fitted again** once
there are a few hundred games between people (`fit` prints the people-against-people line). The
evaluation bar and graph keep the engine's own curve.

**Search noise and the thresholds.** On the review's curve, in the reference, the engine's own
choices (where the played action is the one it found best) lose a median of 0 of the winning
chances, but 0.067 at the 95th percentile and 0.17 at the 99th. That is how far two searches of
the same budget disagree. Lichess's 0.1 inaccuracy step sits well above the 95th percentile,
so lichess's steps are kept. Per player and game, the reference finds 1.85 actions that lose
0.1 or more, 1.0 that lose 0.2 or more, and 0.58 that lose 0.3 or more. That is about 0.9
inaccuracies, 0.4 mistakes and 0.6 blunders in some 12 actions, in the range lichess shows for
club players.

## Calibrating again

`scripts/review-calibrate.mjs` runs the browser core in Node worker threads, scheduled exactly
as a review is, without the browser's throttling of hidden pages:

```sh
cargo wasm
node scripts/review-calibrate.mjs fetch 1000 > target/review/corpus.jsonl
node scripts/review-calibrate.mjs run target/review/corpus.jsonl target/review/ref.json --nodes 500000 --engines 15 --batch
node scripts/review-calibrate.mjs run target/review/corpus.jsonl target/review/n50k.json --nodes 50000 --engines 7
node scripts/review-calibrate.mjs compare target/review/corpus.jsonl target/review/ref.json target/review/n50k.json
node scripts/review-calibrate.mjs run target/review/corpus.jsonl target/review/all.json --nodes 25000 --engines 15 --sample 100000 --batch --cap 8000
node scripts/review-calibrate.mjs fit target/review/corpus.jsonl target/review/all.json
```

`--cap` is the time cap per search, after which the stall watchdog applies. `fit` fits the win
curve. `compare` reports the reference's noise and lapse rates, and for each run: how often its
judgment matches the reference's, the share of the reference's lapses it missed, the share of
its own lapses the reference doesn't have, how often it is two classes off, the mean error of
its drops, the time for a 30-position game, and nodes per second per engine.
