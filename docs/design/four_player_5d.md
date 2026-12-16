# Four-player 5D chess

5D chess with multiverse time travel for four players: free-for-all with points, or two teams.
Players have asked for it for years ("4-player 5D", "2 timeline dimensions"). This page settles
the rules and the presentation, with the reason for each choice. It is the first rule variant on
the shared variant code ([rule_variants.md](rule_variants.md)): the ruleset is
`static/js/variants/four/ruleset.js` on the rules core `static/js/variants/core/rules.js`, played
on the Variants page (`#/variants/four`, or `#/4p`).

## 1. Board and seating

**The 4-player chess cross:** a 14x14 board without its 3x3 corners (160 squares), as in
chess.com's 4-player chess, the best-known 4-player layout. Files are a–n, ranks 1–14.

| Seat | Side | Back line | King, queen | Pawns move |
| --- | --- | --- | --- | --- |
| Red | south | rank 1, d–k | Kh1, Qg1 | up (+rank) |
| Blue | west | file a, 4–11 | Ka7, Qa8 | right (+file) |
| Yellow | north | rank 14, d–k | Kg14, Qh14 | down |
| Green | east | file n, 4–11 | Kn8, Qn7 | left |

Each army is R N B Q K B N R from its owner's left, so every queen is on its owner's left and no
king faces a king across the board. **Turn order is clockwise: Red, Blue, Yellow, Green.**

Why not something new: a hexagonal or 4x8x8 layout would teach a new geometry on top of 5D's,
and the cross is the board 4-player players already know. Its cost, bigger boards (14 wide), is
handled by the view's zoom (section 5).

## 2. Time: boards and turns

In 2-player 5D a timeline's boards alternate White, Black. Here they cycle through the four
seats: the board at index `v` belongs to seat `v mod 4` (v = 4(T−1) + seat), and a board is
named `T3y` for "turn 3, Yellow to move". Moving on a board makes that timeline's next board,
which belongs to the next seat.

**One step in time is one full round (four boards).** A piece moving one step back in time
lands on the board where its own seat was to move one round earlier, so, exactly as in 2-player
5D, a piece only ever arrives on boards of its own seat. Every 5D movement rule stays as it is:
rooks move along one of x, y, T, L; bishops along two; queens and kings along any; knights 2+1
on any two axes.

**The present** is the earliest latest board among the active timelines, and **the seat that
owns the present moves**. A turn is 2-player 5D's action: you must move on every active
timeline whose latest board is the present; you may also move on any other timeline whose latest
board is yours (ahead of the present, or inactive); you submit once the present has moved off
your seat. Without time travel the next player is always the next seat, and a branching travel
puts its new board right after the one it left, which is still the next seat's. (When a new
timeline re-activates an old one that ends further back, the present jumps back to that board
and its owner moves next: the rule is "the present's owner moves", never a fixed rota.)

## 3. Timelines

**One timeline axis, two sides.** Red and Yellow create new timelines on the positive side
(L+1, L+2, ...), Blue and Green on the negative side. Each timeline's label carries the colour
of the seat that created it.

**Activation.** In Teams it is 2-player 5D's rule per side (each team counts together): a side's
timelines are active up to one more than the other side has. In free-for-all each player counts
their own: a player's k-th timeline is active while k is at most the fewest timelines any other
living player has made, plus one (`seatLines`). Sharing a count with the player across the board,
a rival, would let one player's branches use up the other's advantage.

Why pair the seats this way: opposite seats are partners in Teams, so in Teams this is exactly
2-player 5D's White/Black split; in free-for-all each player shares a side with the player across
the board and has both neighbours on the other side, so every branch has someone to answer it.

**Why not "two timeline dimensions"** (a grid of timelines, one axis per pair of seats), the
community's suggestion. It is elegant on paper, but:

- moving along two timeline axes is a sixth movement axis: every piece gains moves (a queen
  goes from 80 directions to 242) and travel paths through a grid are hard to see;
- the boards would need three layout axes (time and two timeline axes) on a flat screen, so
  either rows stop meaning one thing or boards hide behind each other;
- it does not buy anything the one axis lacks: two sides already say who made which timeline,
  and the colour tags say the rest.

Pawns step one timeline toward the other side (Red and Yellow pawns toward L−, Blue and Green
toward L+), and capture one timeline forward and one step in time, as in 2-player 5D.

## 4. Winning and scoring

Two modes, as in 4-player chess:

- **Free-for-all (FFA):** everyone for themselves; points decide.
- **Teams:** Red and Yellow against Blue and Green (opposite seats). Partners' pieces cannot be
  captured and never attack you.

### King capture (from 2026-12-16 19:30 UTC)

**There is no check.** A turn may leave a king where an opponent can take it; a king that is
taken puts its player out (20 points to the taker in free-for-all), as a lost royal always did
(`check: 'none'`, `kingCaptureFrom`). Every opponent's attack on your king is drawn as an orange
threat arrow, as later opponents' attacks were under the next-player rule.

Why: with three opponents attacking across timelines, check made the legal-turn search the
costliest part of the rules. Proving a checkmate could take hundreds of thousands of nodes (game
TMggU6: Blue was mated, yet 300000 nodes, 27 s, did not prove it), and the server's 2 s CPU limit
then refused turns. With king capture a player is out only by losing a king, resigning, flagging
or having no legal turn at all (stalemate, now rare), and the turn check is instant. Kairos plays
it too (`Pos::king_capture`, sent as `kingCapture` in the engine state).

### Check (games created before 2026-12-16 19:30 UTC)

**Check, as chess.com's.** You may not submit a turn that leaves any of your royals capturable
by any opponent (a teammate never counts) before you move again (`check: 'all'`): by the next
player from the boards where they are to move (2-player 5D's test), and by each later opponent
from their own latest boards and from the present's boards once the players before them have
passed them on. If no turn escapes every check, you are checkmated, credited to the player whose
capture it is.

Why those boards: the present's boards must move, so they reach each opponent in turn; a board
ahead of the present need not move, so an attack from one only counts once it is the attacker's
own board. That keeps the 5D case of an opponent attacking you from a board you cannot answer
from turning into a mate out of nowhere.

Before 2026-12-13 19:00 UTC the rule was check by the next player only, other opponents' attacks
being threats (legal to leave, and a king left to them could be captured). It allowed a turn
that escapes the next player and walks into a later one's capture. Games created before then
keep that rule (`rulesAt`, `checkAllFrom`), so their records replay; the same goes for the own
timeline counts of free-for-all (`seatLinesFrom`).

### Elimination

A player is out when they are **checkmated** (no legal turn, and in check: if they passed, the
next player could capture a royal), **stalemated** (no legal turn, not in check), **lose a
royal**, **resign** or **run out of time**. Their pieces stay on every board, grey: they block,
can be captured (for no points), and never move or attack. When an eliminated seat owns the
present, its boards are passed automatically (a grey copy marked "pass"), so the game flows on.

### Points (free-for-all)

| Event | Points |
| --- | --- |
| Capturing a pawn / knight / bishop / rook / queen | 1 / 3 / 5 / 5 / 9 |
| Capturing a promoted queen | 1 |
| Capturing a grey (eliminated) piece | 0 |
| Capturing a royal (its owner is out) | 20 |
| Checkmating a player (credited to the next player, who gives the check) | 20 |
| Being stalemated (you are out, but keep the points) | 20 |
| A turn that attacks the royals of two / three opponents at once | 5 / 20 |

The values are 4-player chess's piece values. Single checks score nothing, so checking is a tool
and not a points farm. The game ends when one player is left; the ranking is by points, then by
who lasted longer. **Claim win:** when two players are left and one leads by 21 or more, the
leader may end the game. Resigning or flagging gives no one points.

### Teams

The first checkmate, royal capture, resignation or flag ends the game: the other team wins. A
stalemate is a draw. No points.

### Other rules

- **Castling** along the back line: the king goes two squares toward a rook that has not moved,
  when the squares between them are empty and the king's square, the square it crosses and the
  square it lands on are not attacked on that board by a living opponent.
- **Promotion** (as chess.com's) on the 8th rank counted from your own side in free-for-all (just past the middle, marked by a dot at the centre, as chess.com's), the 11th in teams, always to a
  queen (the 5D Chess app's rule). Captured, that queen scores 1.
- **No en passant.** With pawns moving in four directions and through timelines it would add
  rules for almost no games.
- **No draw by repetition or by move count**, as in 2-player 5D.

## 5. Presentation

**Layout.** As on the 2-player board: timelines are rows, time runs left to right, one column
per board (four per turn). The present is a vertical band in the colour of the seat to move.
Every board is drawn as the cross, framed in the colour of the seat to move on it.

**Colours.** Red #bf3b43, Blue #4185bf, Yellow #c09526, Green #4e9161, and grey for the
eliminated: the colours 4-player chess players know. Pieces are the site's piece set tinted to
the seat, so they read as the same pieces.

**Who must move where.** The boards the player to move must play are outlined thickly in their
colour, the boards they may play thinly; the action bar says how many must-move boards are left.

**Interaction** is the site's: click or drag a piece and its targets light up on every board
(travel targets too); each move is drawn as an arrow in the mover's colour. The action bar under
the board lists the turn's moves with Undo (Backspace), Clear (Esc) and Submit (Enter), and says
why Submit is not yet allowed (boards left, a king in check) or warns of a threat. The camera
keys, zoom and "go to present" are the 2-player board's.

**Orientation.** Red is at the bottom by default; the rotate tool turns every board a quarter
turn, and "Follow the turn" rotates the player to move to the bottom (hot-seat).

**Clocks.** Four player bars (name, points, clock) in turn order; the bar of the player to move
is lit. Clocks are Fischer clocks: minutes plus an increment per turn; only the mover's runs.
A flag eliminates the player (FFA) or loses for the team (Teams).

## 6. Online play

Four-player games are played online (a room fills its four seats, then the game starts) or studied on the analysis board.
Online play for every rule variant at once is designed in
[rule_variants.md](rule_variants.md#4-online-play-next): a seat-aware game table on the same record
format, checked by the edge function with the same rules core.

## 7. Implementation notes

- **State.** A position is a map of timelines (start index, boards, creator), the seats still in
  the game, the points and the events. Every move returns a new position (boards are copied on
  write), so undo is a stack and replaying a record is a fold.
- **Records.** A game is its mode and its turns; a turn is its seat and its moves
  (`[l, v, x, y, l2, v2, x2, y2]` each) or an event (resign, flag, claim). Notation is the 5D
  form with seat letters: `(0T3y)Nd14e12`, `(1T4r)Qg7>>(0T2r)g5`.
- **Legal turns.** Whether a player has a legal turn (for checkmate and stalemate) is a search
  over the mandatory timelines, one at a time (each needs exactly one move, from it or onto it),
  which stops at the first legal turn. A move that leaves a royal capturable on its own new board
  is cut at once, as no later move can change that board (safe unless the turn branches or could
  capture a royal; then nothing is cut). The search has a node budget: past it the player is
  assumed to have a legal turn, so a game is never ended wrongly.
