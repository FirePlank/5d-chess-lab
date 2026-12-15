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
- [x] No rematch. O, K. (Rematch handshake, seats swapped, same settings; at once against Kairos.)
- [x] No draw offers (button always hidden). O. (Accepted only while the other player's offer stands, checked by the edge function and the database.)
- [x] No Abort before the second move. O, K.
- [x] ~~No promotion choice~~: accepted (variants promote to a queen).
- [x] No per-move engine scores in the move list; stepping back searches again. A.
- [x] No disconnect handling (claim victory / call a draw, "You have disconnected"). O. (Two players: 'vgame' pings, claim windows and the 5-minute abandonment.)
- [x] A two-player friend challenge shows the seat room, not standard's challenge ticket. O.
- [x] ~~No opening name or book hint~~: variants have no opening book (the standard book hint is now hidden on variant boards).

## Medium
- [x] Clock delay (per timeline) not shown. O.
- [x] Clocks don't rewind when stepping back. O.
- [x] Low time: fixed 20 s and no warning sound (standard: base/8 and a sound). O, L.
- [x] No "YOUR MOVE" tab-title flash or 20 s reminder sound. O, K.
- [x] No "leave page?" prompt during a live game. O, K.
- [x] Player bars: names don't link to profiles; different to-move mark; " (you)" appended. O, K. (Four players keep their own bar lit.)
- [x] Game info line differs (standard: variant · speed TC · Casual · Private, started, watchers). O, K.
- [x] Status wording differs online ("Your turn" vs "Your move", "<name> to move" vs "Opponent's move", extra Kairos level line). O, K.
- [x] Can't click pieces to see their moves when it isn't your turn. O, K.
- [x] Clicking a past position jumps to the live one (standard: a toast). O, K.
- [x] The Desktop engine switch is ignored for variants against Kairos. K. (When the desktop app plays the variant; "Native" by Kairos's name.)
- [x] Keyboard: no WASD panning, ArrowUp/Down, `?` help, Ctrl+C copy. A, O, K.
- [x] A finished game opened in analysis loses its resignation/flag result and Black's orientation. A.
- [x] Notation settings (full / lone) ignored. All.
- [x] Auto-flip setting ignored. A.

## Low
- [x] While building a turn every check is drawn, past positions have their "!" badges, and checks come from faded phantom boards, as on the standard board.
- [x] Draft bar hint and button titles worded differently ("turn" vs "action", no F key). All.
- [x] Nav buttons never disable at the start or end. All.
- [x] Input: right-click doesn't deselect; clicking the selected piece re-selects; moving doesn't clear arrows. All.
- [x] Coordinate chip format differs ("L0 T3w · e4" vs "(0T3) e4"). All.
- [x] Move list: empty text, long-form tooltips, engine-line tooltips and the pending style of an unsent turn (online).
- [x] Resign confirmation: modal instead of click twice. O, K.
- [x] Game dialog: no Blindfold view, can't challenge a specific player to a variant. O, K. (Two-player variants; the challenge shows in their header.)
- [x] Saved game's name not shown in the variant analysis game card. A.


## Found later
- [x] Two-player games greyed the loser's pieces and struck out their name ("out"): now only with four players.
- [x] Variant checkmates drew no check lines: every mating check is drawn now, as on the standard board.
- [ ] No chat notices for draw and rematch offers ("You offered a draw.", "Opponent offered a rematch."): the variant chat has no notice lines. O.
- [ ] After a game the server does not withdraw a rematch offer when its player leaves (standard does); the page only disables Rematch while the opponent's page is gone. O.
