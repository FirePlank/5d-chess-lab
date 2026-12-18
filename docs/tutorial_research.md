# Tutorial research (2026-10-24)

Recovered from the research agent's report and rules file (the original scratch file was lost; its
principles list (section 1) and anti-patterns 14-17 did not survive, the rest is as written).
It set how the lessons in `static/js/lessons.js` are written. Short version: `docs/tutorial_lessons.md`.

## Summary

I wrote the research file. It covers 25 cited principles, 40 rules for our step format, 17 anti-patterns, and a breakdown of how lichess's learn mode is built.

**Rules most likely to change the design:**
- **Text:** at most 25 words per message, with a one-line goal (about 10 words) that opens with the action. Explanations come *after* the move, as a one-line takeaway. Lichess's goals run 5-15 words.
- **One new idea per step.** Each concept goes through five stages: show, guided try (with an arrow), independent try (no arrow), twist, then mixed review. Portal's playtests repeatedly had to split rooms that combined two new ideas.
- **Fade the arrows within a lesson.** Lichess draws them only on level 1 (sometimes 2) of each stage, and brings them back only when a new sub-idea appears.
- **Wrong moves:**
  - Show the consequence (play the punishing reply or draw red attacker arrows), give a one-line reason, and snap back to the step's start.
  - Hints escalate on repeat failures: reason, then highlight the piece, then the arrow as the final answer.
  - No lives, and retrying costs one click.
  - Check success with goal conditions rather than one exact move, so any correct solution passes.
- **Counter-intuitive 5D ideas:** ask a one-tap prediction first, then reveal it with an animation, then name the rule. Also build a step that can't be solved under the expected misconception, the way Portal forces you to enter an orange portal.
- **Lessons:** 5–9 steps, about 3–6 minutes. Start with one or two warm-up steps from earlier lessons, put a mixed recap about two-thirds through, and end on a puzzle combining the new idea with an earlier one.
- **Progress:** a course map with a percentage bar, step dots that turn into 1–3 stars, and a completion screen with a "Next" button. Stars measure clean or efficient solves, not just finishing. Best scores never go down, and nothing is hard-locked.
- **Exploration:** free-play boards are allowed, but as their own optional step after the guided ones, never instead of them. The research on novices consistently shows that pure discovery fails them.

**How lichess builds it** (read from the source in `lichess-org/lila`, `ui/learn/src`; the live page only returned its shell):
- **Structure:** 4 categories, 18 stages, about 110 levels, 3–9 levels per stage.
- **Each stage** has a title, a one-line intro shown once before it starts, and a closing sentence.
- **Each level** has:
  - a goal line and a start position
  - a par move count
  - optional arrows
  - stars to collect
  - success and failure checks built from small combinable tests such as `check`, `mate` and `pieceOn`
  - optional scripted opponent replies

  A few flags change failure behaviour:
  - Hanging an undefended piece shows the capture, then fails the level.
  - Some lessons let you make an illegal move so you can see why it fails.
  - In mate lessons, a reply is played after a wrong move to show it wasn't mate.
- **Scoring:** 50 points per star, capture or correct scripted move, plus a bonus of 500 at par, 300 if slightly over, otherwise 100. That maps to 3, 2 or 1 stars.
- **Failure and success:** a failure shows "Puzzle failed! Retry" in place. A success shows a random praise line, then auto-advances after 1.2 seconds.

The file ends with how that model maps onto our steps. It adds four new fields: a prediction question, a hint ladder, dimmed boards, and a step type (play, sandbox or review).

**Source quality:** where I only found secondary summaries, the file labels them [S] and keeps the claim modest. That applies to Kapur's productive-failure figures, the Brod prediction study, the Nintendo four-step articles, and Celeste. I found nothing primary on Into the Breach's or chess.com's tutorial design, so neither is relied on.

## 2. Concrete rules for our format

These rules assume each step has three parts: a message, a board position, a required move (or goal), and a success/failure check.

### 2.1 Text

- **R1. Keep messages short: 25 words or fewer, 2 short sentences at most.** The goal line must fit on one line of about 10 words. Lichess goals run 5–15 words ("Click on the rook / to bring it to the star!"), and stage intros run 10–25 words. Longer explanation goes behind an optional "Why?" toggle, not in the step.
- **R2. Make the instruction the first thing in the message, as an imperative.** For example: "Move the knight back one turn." Context, if any, comes second.
- **R3. Name each concept once, with one term, and keep using it.** Use one each for "timeline", "the present", and "active". No synonyms. This is pre-training, principle 24.
- **R4. Explain after the action, not before.** On success, a one-line takeaway that names what just happened can replace the next step's preamble. Example: "That created a new timeline."
- **R5. No hard line wraps that depend on board size.** The text must still be readable at phone width.

### 2.2 Granularity and sequencing

- **R6. Introduce one new idea per step.** Every other element on the board must already be familiar. If a step needs two new rules, split it, as Portal did with chambers 08 and 15.
- **R7. Sequence each concept as show, then guided try, then independent try, then twist, then mixed review.**
  1. **Show / worked example.** The demo move plays itself, or there's a single obvious move with an arrow. One step.
  2. **Guided try.** Same idea, highlighted target, arrow shown. One or two steps.
  3. **Independent try.** No arrow, still only one plausible piece. One to three steps.
  4. **Twist.** The same rule in a context that changes its meaning. One or two steps. For example: a travel that lands on a board and gives check.
  5. **Mixed review.** At the end of the lesson and at the start of the next one, interleaved with earlier concepts.

  This is the four-step arc, plus fading, plus interleaving.
- **R8. Fade signaling inside each lesson.** Lichess draws arrows only on the first one or two levels of each stage. Rook has arrows on levels 1–2 of 6, and Knight on level 1 of 6. Arrows come back only when a new sub-idea appears, such as the pawn's diagonal capture or double step. Copy this exactly.
- **R9. Reduce degrees of freedom early.** First steps should show the fewest boards, pieces and timelines that still demonstrate the idea. Lichess teaches the rook on an empty board with a single rook. In 5D terms, start with one timeline and two or three boards before showing a real multiverse.
- **R10. Order by the dependency graph** (skill chain, principle 8). One possible 5D chain:
  1. Board and turn layout: reading the board history left to right.
  2. Normal moves on the present board.
  3. Moving through time on the same timeline, which creates a branch.
  4. The new timeline and the "present" line.
  5. Must-move boards and submitting a turn.
  6. Moves across timelines (sideways).
  7. Check across time and space.
  8. Active versus inactive timelines.
  9. Checkmate.

  Never ask for a move that depends on a later node.
- **R11. Keep all non-target pieces still.** Use a scripted opponent, like lichess's `scenario`, rather than a live engine reply during teaching steps. Use a live engine only in free-play or challenge steps.

### 2.3 Signaling

- **R12. Highlight only what the step needs:**
  - the piece to move (a selection glow)
  - the target square or board (a star or target marker)
  - at most one arrow per move to make
- **R13. Use a color grammar and never deviate from it.** Lichess uses three:
  - green arrow: your intended move
  - red arrow: an enemy threat or attacker
  - yellow: a check or a capture line
- **R14. Dim irrelevant boards.** In 5D, many boards will be on screen. Lower the contrast of boards that don't matter in this step (coherence and signaling) rather than hiding them, so the spatial layout stays stable.
- **R15. Use spatial contiguity.** Put the message near the board it concerns, or draw a leader line to it, rather than in a far sidebar. If the layout fixes the text position, highlight the board instead.
- **R16. Animate the consequence of each move.** Make the branching visible: a new timeline row sliding in, or the present-line marker moving. This is the 5D equivalent of Portal's "see yourself through the portal."

### 2.4 Wrong moves

Lichess offers several different failure behaviors. Pick the right one per step.

- **R17. Restrict illegal moves.** Only legal moves are droppable, using lichess-style `dests`. The exception is a step whose lesson is legality; see R20.
- **R18. A legal but wrong move gets this sequence:**
  1. Show the consequence. Briefly play the punishing reply, or draw red arrows to the attacker. Lichess, after a blunder, puts a red "!" on the attacker, plays the capture after 600 ms, then fails the level. In mate lessons it plays a random reply to show that the move wasn't mate.
  2. Give a one-line, task-focused reason. For example: "That piece can be taken by the bishop on board L+1." Not "Wrong!"
  3. Snap back to the start of the step. Don't make the learner set it up again.

  Never just reject the move silently.
- **R19. Escalate hints on repeated failure.**
  - 1st failure: the reason (R18).
  - 2nd failure: a nudge that highlights the piece or board.
  - 3rd failure: the arrow, which is the bottom-out answer.

  The step still requires the learner to make the move, so the bottom-out works as a worked example (principle 23). Track whether the arrow was needed and use it for scoring and spaced review.
- **R20. For legality lessons, allow the illegal move.** Then show why it fails. Lichess's `offerIllegalMove` in "Out of check" does this, and when you move into check it draws red arrows from the king's attackers. Use it for "you must move on this board" and "this would leave your king in check from another timeline."
- **R21. Make failure cheap and fast:**
  - one click to retry
  - under 1 second to reset
  - no lives, hearts or lockouts in the tutorial

  Lichess shows "Puzzle failed! Retry" and restarts the level in place.
- **R22. Accept equivalent correct answers.** Check the goal, not one exact move, wherever the idea allows. Lichess uses success predicates (`check`, `mate`, `extinct('black')`, stars collected) rather than move lists. Use an exact move list (a scenario) only when the specific move is the lesson.

### 2.5 Free exploration

- **R23. Use sandbox steps.** After the independent try of a major concept, add one optional "play around" board. It has no goal and only a "Continue" button, and the engine stays off or passive. Gee calls these "sandboxes." Keep them optional and after the guided steps, never instead of them (principle 13).
- **R24. Put free play in a safe board, never mid-lesson.** A free move that changes the position must not break the next step's check. Free play gets its own step type.
- **R25. Never punish exploration in sandboxes.** No score is affected and no "failed" state appears.

### 2.6 Lesson length and progress

- **R26. Size lessons for about 3–6 minutes, usually 5–9 steps.** Lichess stages have 3–9 levels each: about 110 levels across 18 stages and 4 categories. Duolingo lessons take a few minutes and introduce about 5–7 items each.
- **R27. Use three progress layers:**
  - **Course map.** Categories, then lessons, each marked not started, in progress or complete, plus an overall percentage bar. Lichess's home shows "Progress: N%".
  - **In-lesson step dots.** Numbered dots that turn into stars when cleared, and the current one is highlighted. This is lichess's `progressView`.
  - **Per-step result.** A short random praise line ("Excellent!", "Great job!"), then auto-advance after about 1.2 s.
- **R28. Stars measure efficiency or clean solves, never completion alone.** Completion should be almost guaranteed; stars give experts something to chase.
  - 3 stars: no hint arrow and no wrong move (or at par)
  - 2 stars: one miss
  - 1 star: solved with the bottom-out hint

  Lichess's version is par-based: 3 stars at or under `nbMoves`, 2 stars within max(1, par/8) moves over, otherwise 1.
- **R29. Never lower a saved best score.** Lichess keeps the maximum per level. Let any lesson or step be replayed from the map. Lichess doesn't lock future levels; we may soft-recommend an order but should not hard-lock.
- **R30. Persist progress locally from step 1, so it survives a reload,** plus server sync if accounts exist.

### 2.7 Recap and review

- **R31. Add a recap step about two-thirds of the way through each lesson.** It should be an independent mixed problem, not text.
- **R32. Open each lesson with one or two warm-up steps from earlier lessons.** This gives spaced retrieval with interleaving (principles 16, 18 and 19), and it doubles as a check that the prerequisite is still held.
- **R33. Add a "Review" mode.** It pulls steps the learner needed hints on, weighted by time since last seen. A simple Leitner box or half-life schedule is enough.

### 2.8 Counter-intuitive concepts

5D concepts that need this treatment:
- moving to the past creates a timeline rather than changing history
- the present can be pulled back
- you may have to move on several boards per turn
- timelines beyond the limit are inactive
- check can come from another board

- **R34. Predict, then reveal, then explain.** Before the move, ask a one-tap prediction with 2–3 choices. Example: "What happens if the knight jumps back to turn 2? (a) the old board changes (b) a new board appears below." Then the learner makes the move, the animation shows the truth, and one line names the rule. Wrong predictions are the most valuable (principle 20), so don't penalize them in the score.
- **R35. Build a step that can't be solved under the misconception.** This is the Portal orange-portal technique. Example: a puzzle where the only win requires using the new timeline's piece, so learners who think "history got overwritten" must confront the branch.
- **R36. Contrast with ordinary chess explicitly, once.** "In normal chess X; here Y." Novices map onto their existing schema anyway, so name the mismatch.

### 2.9 Ending a lesson

- **R37. End on a "conclusion" step that combines this lesson's idea with one earlier idea,** the kishōtenketsu test. It should feel like a small puzzle, not a drill.
- **R38. Show a completion overlay.** It has:
  - the lesson stars
  - a score count-up
  - a one-sentence takeaway (lichess: "Congratulations! You have successfully mastered the rook.")
  - a primary "Next: <lesson>" button and a secondary "Back to menu"

  This is lichess's `stageComplete`.
- **R39. Show the next lesson's title on the end screen** to keep momentum, and offer the "Try it vs the engine" sandbox when it makes sense.
- **R40. Show a lesson's intro overlay only on its first visit.** It has a title, an illustration, a single 10–20-word hook, and a "Let's go!" button. Lichess shows `stageStarting` only when `levelId === 1 && stageScore === 0`.

---

## 3. Anti-patterns

1. **Walls of text, or several messages before the first move.** Readers skim 20–28% of words (NN/g). If the learner can't act within about 5 seconds of a step loading, the step is too wordy.
2. **Teaching rules the learner can't use yet.** Explaining timeline activity before the learner has made a second timeline adds load with nowhere to store it (Gee's just-in-time principle; CLT). Every rule taught must be used in the next 1–2 steps.
3. **Two new ideas in one step,** for example the first time travel plus check. Portal had to split chambers that did this.
4. **Unguided discovery for complete novices,** such as "here's the board, figure it out." It fails novices (Kirschner et al.). Sandboxes come only after guided steps.
5. **Scaffolds that never fade.** Arrows on every step turn the tutorial into click-the-arrow and stop learning (expertise reversal). Lichess drops arrows after the first level of a stage.
6. **Silent rejection of wrong moves, or a bare "Wrong."** Give the consequence and the reason (Shute: specific and task-focused).
7. **Punishing failure:** lives, hearts, forced restarts of the whole lesson, or score loss for wrong *predictions*. Failure must be cheap, local and informative.
8. **Punishing exploration.** Treating any off-script but legal move as "failed" when the goal was still reachable. Use goal predicates (R22).
9. **Hint ladders that jump straight to the answer, or can be clicked through in a burst.** Rate-limit or require an attempt between levels (help abuse).
10. **Hard-locking lessons** so a returning or advanced player can't skip. Lichess leaves every level linkable.
11. **Decorative clutter:** busy backgrounds, extra boards in view, moving UI during a step (the coherence principle; Portal's art cleanup).
12. **Inconsistent vocabulary or color meaning** between steps.
13. **Purely blocked practice with no mixed review.** It feels fluent but doesn't last (Rohrer; Bjork).

(Anti-patterns 14-17 and the principles list were not recovered.)
