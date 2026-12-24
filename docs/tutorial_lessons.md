# Writing tutorial lessons

Read this, **`docs/tutorial_research.md`** (the research the lessons were designed from: text length, sequencing, hints, wrong moves), the header comment of `static/js/lessons.js` (the step types and `mark` syntax) and two
or three existing lessons of the same kind **before** writing or changing a lesson. Copy their
shape; don't invent one. `node tests/tutorial.mjs` plays every step through the rules core.

## Where the content comes from
- Positions and ideas come from the community (Los Bro SPQR reviews the tactics and f7 lessons).
  Credit them in the commit message. A position pasted from Discord has `:thumbsdown:` where the
  text means `-1` (the timeline number).
- Never guess a solution. Load the position in the rules core and ask it: `search` finds a best
  action, then `play` it and check `status === 'checkmate'`. Enumerate the other mating actions
  (`targets` + `check_move`) so `solution`, `alts` and `also` cover what really works.
- Read the check the engine reports (`view.checks`: from/to as `[l, t, file, rank]`) to name the
  line correctly. Checks are found on the phantom position (after the opponent's forced moves).

## Shape of a lesson
- `id`, `title`, `blurb`, `category`, a two-line `recap`, then `steps`.
- One short message and one thing to do per step. Research rule R1: **25 words or fewer, two short sentences at most, the instruction first as an imperative** ("Checkmate in one. Line your bishop up..."); explanation comes after the move, in `ok`. The test only enforces 32. One new idea per step; show, guided try, independent try, twist; arrows/hints fade (the hint ladder is automatic); predict-then-reveal for counter-intuitive ideas (`predict`: only when the very next move shows the answer; the guess is never judged or the answer marked before it); 5-9 steps per lesson.
- A `read` step followed by a `play` step without `at` is merged into one by the tutorial, so a
  `read` should lead into the instruction.
- `play` steps: `solution`, and a `goal` (`goals.mate()`) when several actions are fine. `wrong`
  is both the explanation of a wrong move and the first hint (the clue). `why` explains
  particular wrong moves. `ok` explains why it worked.
- A non-mating answer in a checkmate lesson is met by the opponent's escape reply (automatic).
- Marks must name boards that exist; voids name places with no board. No check and every
  timeline active as a step opens, unless the step says `check` or `inactive`.
- Each category belongs to a level (`LEVELS`): basics (all a new player needs), intermediate, extra.
  A lesson that isn't needed to play a first game is not basics. LESSONS keeps the levels' order.
- Keep histories short, about 7 turns (14 boards) at most: longer ones are too small to read. Cut
  waiting moves from a community position, then check its claims again on the short version (a
  Jurassic cut to 4 turns stopped working; 6 turns kept it). On a phone a long game opens at the
  first marked square or board of a question, or at the present for a move: mark what it asks about.

## Wording rules (from the owner's feedback)
- Say **checkmate**, not "mate", for beginners (puzzle theme names are the exception).
- Describing a specific move through several dimensions: **turn first, then timeline, then
  file/rank** ("one turn back, one file right"). General talk about the dimensions keeps file and
  rank first ("file, rank, turn and timeline"). "Same square, two turns back" is fine as is.
- Questions must be about the position shown, and answerable from it: where possible the correct
  option is a move that exists on that board. Don't state the answer in the question.
- If a step already tells the learner to make a move, let them make it; no Continue first.
- Explain *why* a rule exists, briefly, where the lesson introduces it (exiled kings, active
  timelines). Don't overclaim: say "one reason", not "the only reason".
- Arrows in `threats` draw both ends with one board colour; don't use them to point from a
  white-to-move board at a black-to-move one. Ring squares instead.

## After editing
- `node tests/tutorial.mjs`, then try the lesson in the browser with real clicks (Back,
  Undo/Clear, a wrong move, the solution).
- Commit and push (site work is autonomous); no AI attribution.
