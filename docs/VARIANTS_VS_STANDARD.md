# Rule variants vs standard 5D: what still differs

A variant game should look and behave exactly as a standard one, except for its rules (fog,
spells, drops and four players are intended). This lists every user-visible difference found by
a code audit on 2026-12-15, most noticeable first. Tick an item off (or delete it) when it is
fixed; add any new one found.

Modes: A analysis, K against Kairos, O online, L local (one device). Variant games against Kairos
run on the online table, so O items apply to K too.

## High
- [x] Auto-submit: standard's `#tool-autosubmit` (on by default in analysis) sends a lone move; variants always need Submit. A, O.
- [x] E key does nothing on variant analysis, though the engine card says "press E". A. (bug)
- [x] Engine keeps the old lines after switching to a sibling variation at the same ply (position key is the ply count). A. (bug)
- [x] No eval bar. A.
- [x] No eval graph. A.
- [x] No game review (Review card, Review after a game). A, O, K.
- [x] ~~No check sounds~~: not a difference: the site has no check sound file, and standard plays none either.
- [x] ~~No win/loss/draw end sounds~~: not a difference: win, loss, draw and end are all the same GenericNotify sound.
- [ ] No rematch. O, K.
- [ ] No draw offers (button always hidden). O.
- [ ] No Abort before the second move. O, K.
- [x] ~~No promotion choice~~: accepted (variants promote to a queen).
- [x] No per-move engine scores in the move list; stepping back searches again. A.
- [ ] No disconnect handling (claim victory / call a draw, "You have disconnected"). O.
- [ ] A two-player friend challenge shows the seat room, not standard's challenge ticket. O.
- [x] ~~No opening name or book hint~~: variants have no opening book (the standard book hint is now hidden on variant boards).

## Medium
- [ ] Clock delay (per timeline) not shown. O.
- [ ] Clocks don't rewind when stepping back. O.
- [ ] Low time: fixed 20 s and no warning sound (standard: base/8 and a sound). O, L.
- [ ] No "YOUR MOVE" tab-title flash or 20 s reminder sound. O, K.
- [ ] No "leave page?" prompt during a live game. O, K.
- [ ] Player bars: names don't link to profiles; different to-move mark; " (you)" appended. O, K.
- [ ] Game info line differs (standard: variant · speed TC · Casual · Private, started, watchers). O, K.
- [ ] Status wording differs online ("Your turn" vs "Your move", "<name> to move" vs "Opponent's move", extra Kairos level line). O, K.
- [ ] Can't click pieces to see their moves when it isn't your turn. O, K.
- [ ] Clicking a past position jumps to the live one (standard: a toast). O, K.
- [ ] The Desktop engine switch is ignored for variants against Kairos. K.
- [x] Keyboard: no WASD panning, ArrowUp/Down, `?` help, Ctrl+C copy. A, O, K.
- [x] A finished game opened in analysis loses its resignation/flag result and Black's orientation. A.
- [x] Notation settings (full / lone) ignored. All.
- [x] Auto-flip setting ignored. A.

## Low
- [ ] While building a turn: every check is drawn now and past positions have their "!" badges; still no phantom boards (the faded boards checks come from).
- [x] Draft bar hint and button titles worded differently ("turn" vs "action", no F key). All.
- [x] Nav buttons never disable at the start or end. All.
- [x] Input: right-click doesn't deselect; clicking the selected piece re-selects; moving doesn't clear arrows. All.
- [x] Coordinate chip format differs ("L0 T3w · e4" vs "(0T3) e4"). All.
- [ ] Move list: empty text, long-form tooltips and engine-line tooltips done; the pending style of an unsent turn is still missing (online).
- [ ] Resign confirmation: modal instead of click twice. O, K.
- [ ] Game dialog: no Blindfold view, can't challenge a specific player to a variant. O, K.
- [x] Saved game's name not shown in the variant analysis game card. A.


## Found later
- [x] Two-player games greyed the loser's pieces and struck out their name ("out"): now only with four players.
- [x] Variant checkmates drew no check lines: every mating check is drawn now, as on the standard board.