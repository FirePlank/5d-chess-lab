# Drawback 5D

Each player has a secret drawback: a rule only they must keep. The site enforces every one, on
the page and on the server (`static/js/variants/drawback/`, the rules core's hooks), so it
can't be broken. As in 2D Drawback Chess there is no check: you may leave a king attacked, and
you win by capturing a king, on any timeline. A player with no legal turn loses. This file is
the design; the ranking tables below are generated from `catalog.js` (regenerate them when it
changes).

## Rules that make drawbacks work in 5D

- **No check, king capture.** Drawbacks that stop a king from moving, forbid captures or force
  moves can't coexist with "you must get out of check". Capturing the king is the only win
  condition besides a drawback's own loss.
- **Castling ignores attacks** with check off (as in Spell and Atomic here). drawbackchess.com
  lets the opponent take a king that castled through an attack on the squares it crossed; we
  don't, since a 5D attack can come from any board.
- **No legal turn loses.** A drawback may leave you with nothing to play: that is its cost.
- **A turn is all your boards.** "In a row" means your consecutive moves, across turns too. "Your
  last turn" is all of its moves. "Must" drawbacks (Checkers, Pac-Man...) apply per board, to
  the move of the board the piece starts on, so a must on one board never stops another board's
  move.
- **"Attacked"** is 5D's check: an enemy piece on a latest board could capture there. It is
  looked at once, at the start of your turn. **"On its board"** is the board a piece moves from.
  Defence and same-board attacks (Deer in the Headlights, Friendly Fire) are measured on that
  one board.
- **Losses** ("you lose if...") are checked at the start of every turn, either player's. The
  player who just moved is checked first.
- **Random details** (a square, a rank, a turn) are drawn when the drawback is dealt.
  Turn-by-turn draws (Gambler, Colorblind...) come from that seed and your turn number. Your
  page shows the current draw at the start of your turn.

## Choosing who gets what

[drawbackchess.com](https://www.drawbackchess.com)'s own rules (its How to Play) match the
core here: the game enforces each drawback, there is no checkmate or stalemate, and a captured
king or no legal move loses. It also deals the **stronger player a more significant drawback**,
from its players' ratings, and scores a win against an easier drawback for more. We have no
rated variants yet, so the level is chosen in the room instead:

1. **Difficulty per side, set in the room.** The setup dialog (online, or a friend) has a level
   for your drawback and one for your opponent's: none, 1 Light to 5 Brutal, or ? (a random
   level, drawn when the room is made and shown in the room). Equal levels are a fair game;
   giving the stronger player a heavier level is a handicap. The default is Medium against
   Medium. The room's line shows both levels, so whoever joins knows the deal.
2. **The drawback itself is dealt at random from its level**, in secret, by the server. It
   uses an HMAC of the game id and seat, keyed by the service key, so it is never stored and
   can't be read from the database. Nobody, not even the room's creator, picks it.
3. **Your page knows only your own.** You may **reveal** it to your opponent at any time (a
   notice in the chat says so). Spectators see neither until the game ends, and then everyone
   sees both, with the one that ended the game marked.
4. **Rematches keep the levels with the players** (their seats swap, so do the levels) and deal
   new drawbacks.
5. **Analysis board:** pick any drawback for either side; the line on the board must keep them.

Possible later steps: rating-based levels once variants are rated (drawbackchess.com's way), "pick 1 of 3 dealt" before the first move, and Kairos
playing Drawback once the engine can read a drawback's move filter.

## The 2D drawbacks left out, and why

- **They need an engine or hidden UI:** Ichthyophobe (Stockfish's move), Devil on Your Shoulder,
  Fog of War (its own variant here), Reconnaissance.
- **Single-piece identity doesn't survive time travel:** a piece is copied onto every new
  board, so "this piece" has many copies. Battle Fatigue, Shapeshifter, Fixation, Guerilla
  Tactics, True Love and Leveling Up don't carry over.
- **Ill-defined across many boards:** Eye of Sauron, Paranoid, Irresistible, Relay Race,
  Exclusivity Clause, Reflective, Boxing with Shadow, Obsession, Jumpy, Cowardly, Death Wish,
  Closed Book, Helicopter Parent, Medusa, Inching Forward, Fischer Random, Crusade, Triple Play,
  Blinded by the Sun, Left to Right, Cowering in Fear, Shellshocked, Royal Jubilee, You Best
  Not Miss. Each needs a whole-multiverse attack or defence test on every move, or a rule about
  "the board" that has no single answer with many boards in play.
- Some were merged into 5D versions: Separation of Church and State, Stay at Home, the Duck
  (Sleeping Duck), Queen Disguise (by axes instead of rook or bishop).

## The ranking

Ranked by how often the drawback binds and how much a bound move costs. Light ones touch a
piece's rarer moves (most 5D games barely use a rook's time travel). Medium ones change your
plan: you can't capture freely, or must keep a condition. Heavy ones decide many positions.
Brutal ones lose to an opponent who works them out. 5D chess has many boards a turn, so
per-move restrictions bind more often than in 2D, and turn-level musts (a capture every turn)
are easier to keep. "Enforced as": **move**, a move is refused; **turn**, a turn can't be
submitted; **loss**, the game ends.

### 1 · Light (12): you will barely notice it

| # | Drawback | 5D only | Enforced as | Rule |
|---|---|---|---|---|
| 1 | Vegan |  | move | You can't capture knights. |
| 2 | No Shuffling |  | move | Your rooks can't move sideways (along a rank). |
| 3 | Professional Courtesy |  | move | Your pieces (not pawns) can't capture a piece of their own kind: no knight takes a knight. |
| 4 | Just Passing Through |  | move | You can't capture on rank 5, on any board. |
| 5 | Rooted King | ✓ | move | Your king can't travel: no moves back in time or to another timeline. |
| 6 | Butterfly Effect | ✓ | move | Your pawns never leave their timeline: no pawn moves or captures across timelines. |
| 7 | Jet-Lagged Knights | ✓ | move | Your knights can't travel: they jump on their own board only. |
| 8 | Rook Roots | ✓ | move | Your rooks can't travel. |
| 9 | Bishops of the Present | ✓ | move | Your bishops can't travel. |
| 10 | Here and Now | ✓ | move | You can only capture on active timelines. |
| 11 | Truant |  | move | You can't move a piece from a square one of your moves landed on in your last turn (on that timeline). |
| 12 | Cess |  | move | You can't move to the h-file. |

### 2 · Mild (42): a small handicap

| # | Drawback | 5D only | Enforced as | Rule |
|---|---|---|---|---|
| 1 | Queen of the Moment | ✓ | move | Your queens can't travel. |
| 2 | Entrenched |  | move | Your rooks can't move more than 2 squares (or turns, or timelines). |
| 3 | Out of Breath |  | move | Your king can only move once all game (one move, on one board; castling counts). |
| 4 | True Gentleman |  | move | You can't capture queens. |
| 5 | Horse Tranquilizer |  | move | Your knights can't capture. |
| 6 | Sibling Rivalry |  | move | You can't move a piece next to an enemy piece of its own kind (on the board it lands on). |
| 7 | Church and State |  | move | Your bishops can't move next to your king, and your king can't move next to your bishops (on the board it lands on). |
| 8 | Shadow Queen |  | move | Your queens can only move to dark squares. |
| 9 | Short Memory | ✓ | move | Your pieces travel at most one turn back in time. |
| 10 | Side Loyalty | ✓ | move | Your pieces can't move onto your opponent's side of the multiverse: the timelines they create. |
| 11 | Haunted |  | move | You can't move to a square you have captured on (on that timeline). |
| 12 | Superstitious |  | move | You can't move to a square your opponent has captured on (on that timeline). |
| 13 | Escort Mission |  | move | If your king can capture on its board, it must (when that board moves). |
| 14 | Evil Twin |  | move | If a piece can capture an enemy piece of its own kind on its board, that board's move must be such a capture. |
| 15 | Pac-Man |  | move | If you can capture a pawn on a board, that board's move must capture a pawn. |
| 16 | Greedy |  | move | You can't capture a piece if you could capture a more valuable one on the same board. |
| 17 | Diplomatic Immunity |  | move | You can't capture a piece that moved in your opponent's last turn, unless that move was a capture. |
| 18 | Turn the Other Cheek |  | move | You can't recapture: no capture on a square where your opponent captured in their last turn (on that timeline). |
| 19 | Whites of Their Eyes |  | move | Your captures can be at most 2 squares (or turns, or timelines) long. |
| 20 | Bipartisanship |  | move | You can't move left twice in a row, or right twice in a row (moves straight up, down or through time don't count). |
| 21 | Quit Horsing Around |  | move | If you moved a knight in your last turn, you can't move a knight this turn. |
| 22 | Gambler |  | move | Each turn one kind of piece (not the king) can't move, drawn at random. It shows at the start of your turn. |
| 23 | Winds of Fate |  | move | Each turn you can't move left, or can't move right, drawn at random. It shows at the start of your turn. |
| 24 | Number of the Beast |  | move | You can't move to your sixth rank. |
| 25 | Outflanked |  | move | You can't capture on the edge of a board (the a- and h-files, the first and last ranks), except kings. |
| 26 | Prima Donna |  | move | You can't have two pawns on the same file of a board: no pawn may move onto a file where you have another pawn. |
| 27 | Separation Anxiety |  | move | Your pawns next to your king can't move away from him (your king may leave them). |
| 28 | Stop Stalling |  | move | Your pieces can't move purely sideways (only along a rank). |
| 29 | Peons First |  | move | You can't move a piece standing right behind one of your own pawns. |
| 30 | Comfort Zone |  | move | If a board's move can land on e3, it must. |
| 31 | Sleeping Duck |  | move | A duck sleeps on e3 of every board: your pieces can't land on it or pass through it. |
| 32 | Rook Buddies |  | move | You can't move your rooks until two of them have been connected: on one board, the same rank or file, nothing between. |
| 33 | No Time Assassins | ✓ | move | You can't capture by traveling: every capture stays on its board. |
| 34 | Branch Cooldown | ✓ | move | After a turn in which you created a timeline, you can't create one. |
| 35 | Main Line Loyalist | ✓ | move | Your pieces on the main timeline (L0) can't leave it. |
| 36 | One Capture a Turn | ✓ | move | You can capture at most once per turn. |
| 37 | Minimalist | ✓ | move | You only move on the boards you have to (those at the present): never on the others. |
| 38 | Sleepy King |  | move | Your king can only move when it is attacked. |
| 39 | Hipster |  | move | You can't move the kind of piece your opponent moved last. |
| 40 | Flatterer |  | turn | If your opponent's last move was a pawn move, your turn must include a pawn move; if not, a move of another piece. |
| 41 | Barbarian Rage |  | move | If your last move captured, your next move must capture if its board can. |
| 42 | Simp |  | loss | You lose if you have no queen on any of the latest boards. |

### 3 · Medium (59): changes how you play

| # | Drawback | 5D only | Enforced as | Rule |
|---|---|---|---|---|
| 1 | Timeline Cap | ✓ | move | You can create at most 2 timelines all game. |
| 2 | Time-Shy | ✓ | move | You can never create a timeline: no moves to a board of the past. |
| 3 | Grounded | ✓ | move | Your pieces can't move back in time (moving to another timeline's board of the same time is fine). |
| 4 | Anchored | ✓ | move | Your pieces can't move between timelines (back in time on their own timeline is fine). |
| 5 | Spooky Knights | ✓ | move | Your knights can only move by traveling: every knight move changes time or timeline. |
| 6 | Diverse Portfolio | ✓ | move | In one turn you can't move two pieces of the same kind. |
| 7 | Overachiever | ✓ | turn | You must move on every board you can: you submit only when none of your boards has a move left. |
| 8 | Time Lord | ✓ | turn | If you haven't traveled in your last two turns and you can, your turn must include a travel. |
| 9 | Balanced Multiverse | ✓ | loss | You lose if you have created 2 more timelines than your opponent. |
| 10 | Exile | ✓ | loss | You lose if, at the start of your turn, none of your kings stands on an active timeline. |
| 11 | King of the Hill |  | loss | From your second turn on, you lose if you start your turn without a piece on d4, e4, d5 or e5 of an active board. |
| 12 | Ivory Tower |  | loss | You lose if you start your turn with an enemy piece next to one of your kings (on a latest board). |
| 13 | Hold Them Back |  | loss | You lose if an enemy pawn stands on your half of a latest board. |
| 14 | Tower Defense |  | move + loss | You can't move your rooks, and you lose if you have no rooks left on the latest boards. |
| 15 | Modest |  | loss | You lose if you have more pieces than your opponent on the latest boards. |
| 16 | Three Check |  | loss | You lose when you start your third turn with a king attacked. |
| 17 | Rook on the Seventh |  | loss | By your 15th turn, you must have moved a rook to your seventh rank, or you lose. |
| 18 | Doctor Octopus |  | move | You can capture pieces other than kings only 8 times all game. |
| 19 | Power Cells |  | move | A piece can't move farther than the number of your pawns on its board. |
| 20 | Lame Duck |  | move | You can't move your king (castling neither). |
| 21 | Skittish |  | turn | If a king of yours is attacked at the start of your turn, your turn must include a king move. |
| 22 | Savior Complex |  | turn | If a king of yours is attacked at the start of your turn, your turn must include a queen move. |
| 23 | Respectful |  | turn | You can't give check: you can't end your turn attacking an enemy king. |
| 24 | Conscientious Objectors |  | move | Your pawns can't capture. |
| 25 | Elephants Fear Mice |  | move | Your pieces other than pawns can't capture pawns. |
| 26 | Trophy Queen |  | move | Your queens can't capture. |
| 27 | Queen Bee |  | move | Once a queen of yours captures, you can no longer move queens. |
| 28 | Crossing the Rubicon |  | move | Your pieces on your opponent's half of a board can't move back to your half. |
| 29 | Punching Down |  | move | Your pieces can't capture pieces worth more than them (anything can capture a king). |
| 30 | Snipers |  | move | Your bishops can only capture from at least 3 squares (or turns, or timelines) away. |
| 31 | Simplifier |  | move | If a piece can capture a piece of equal or greater value on its board, that board's move must be such a capture. |
| 32 | Checkers |  | move | If you can capture on a board, that board's move must be a capture. |
| 33 | Remorseful |  | move | You can't capture twice in a row (your last move, even in your last turn, counts). |
| 34 | Oddball |  | move | You can only capture on your odd-numbered turns (1, 3, 5...). |
| 35 | Even Keeled |  | move | You can only capture on your even-numbered turns (2, 4, 6...). |
| 36 | Horse Eats First |  | move | On a board where you have a knight, only knights can capture. |
| 37 | Chivalry |  | move | Only your knights can capture rooks and queens. |
| 38 | Left for Dead |  | move | You can only capture to your left (a capture must move toward your left side of the board). |
| 39 | Far Sighted |  | move | Your pieces can't capture pieces right next to them (one square, turn or timeline away). |
| 40 | Cheerleaders |  | move | Your pieces other than pawns can only capture when they start next to one of your pawns. |
| 41 | Social Distancing |  | move | Your moves that don't capture can't land next to an enemy piece. |
| 42 | Pack Mentality |  | move | Every move must land next to another of your pieces (on the board it lands on). |
| 43 | Spread Out |  | move | Your pieces other than pawns can't move next to another of your pieces other than pawns, and you can't castle. |
| 44 | Stay at Home |  | move | Your queens can only move to your first two ranks. |
| 45 | Messy Divorce |  | move | Your pieces can't cross between the queenside (a-d files) and the kingside (e-h). |
| 46 | Hopscotch |  | move | Your moves must alternate between landing on light and dark squares. |
| 47 | Alternator |  | move | Your moves must alternate between pawn moves and moves of other pieces. |
| 48 | Scorched Earth |  | move | You can't move to a square you have moved a piece from (on that timeline). |
| 49 | Colorblind |  | move | Each turn you can't move to light squares, or can't move to dark squares, drawn at random. It shows at the start of your turn. |
| 50 | Hand and Brainless |  | move | Each turn one kind of piece is named at random: on a board where it can move, it must be the one that moves. |
| 51 | Simon Says |  | move | Your moves must land on the same color of square as your opponent's last move. |
| 52 | Hedonic Treadmill |  | move | You must move a piece at least as valuable as the piece your opponent moved last. |
| 53 | Going the Distance |  | move | Every move must go at least as far as your opponent's last move. |
| 54 | Stir Crazy |  | turn | If you haven't moved a king in your last 4 turns, your turn must include a king move. |
| 55 | Bishop Fan Club |  | move | Your pawns promote to bishops, and your king and queens move only like bishops (along exactly two axes). |
| 56 | Drag |  | move | Your queens move like kings: one step. |
| 57 | Queen Disguise |  | move | Your queens are secretly another piece: once a queen moves along some number of axes (1 like a rook, 2 like a bishop, 3 or 4), all your queens move only that way. |
| 58 | Protected Pawns |  | move | Your pawns can only move to squares defended by your other pieces (on the board they land on). |
| 59 | Rising Water |  | move | Every 8 of your turns, the water rises one rank from your side: you can't move pieces on flooded ranks or move to them. |

### 4 · Heavy (30): a real handicap

| # | Drawback | 5D only | Enforced as | Rule |
|---|---|---|---|---|
| 1 | Leaps and Bounds |  | move | You can't move a piece just one step (one square, turn or timeline): your king only castles. |
| 2 | Earthbound | ✓ | move | Your pieces never travel: every move stays on its board. |
| 3 | Echo Chamber | ✓ | move | Every move of a turn must be made by the same kind of piece as the turn's first move. |
| 4 | Chrono-Anxiety | ✓ | loss | You lose if your opponent has created 2 more timelines than you. |
| 5 | Homeland Security |  | loss | You lose if an enemy piece stands on your first two ranks of a latest board. |
| 6 | Boastful |  | loss | You lose if you have fewer pieces than your opponent on the latest boards. |
| 7 | My Kingdom for a Horse |  | loss | You lose if your opponent captures one of your knights. |
| 8 | Siege |  | loss | By your 20th turn you must have captured an enemy rook, or you lose. |
| 9 | Warlord |  | loss | From your 12th turn on, you lose if you start your turn with a king on your first two ranks of a latest board. |
| 10 | Moving Day |  | loss | From your 21st turn on, you lose if you start your turn with a piece on your first rank of a latest board. |
| 11 | Abstinence |  | loss | You lose if your opponent has two pieces of the same kind (not pawns) side by side on a latest board. |
| 12 | Unspooling |  | move | Your moves can cover 120 squares in all (a move's length is its longest step in any direction). When it runs out, you can't move. |
| 13 | Get Down, Mr. President |  | move | You can't move your king while one of your kings is attacked (at the start of your turn). |
| 14 | Control Center |  | move | Your moves that don't capture must land on the four central files (c to f). |
| 15 | Champing at the Bit |  | move | Your pawns can only make two-step moves (two squares, or two timelines). |
| 16 | Windup Toys |  | move | From your 13th turn on, your knights and bishops can't move. |
| 17 | Monkey See |  | move | You can only capture with kinds of pieces your opponent has captured with. |
| 18 | Eye for an Eye |  | turn | If your opponent captured in their last turn, your turn must include a capture. |
| 19 | Bloodthirsty |  | turn | From your 4th turn on, after two turns without a capture, your turn must include one. |
| 20 | Glorious Battle |  | turn | Your turns 10 to 13 must each include a capture. |
| 21 | Centralized Command |  | move | You can only capture if you moved a king this turn or in one of your last two turns. |
| 22 | Torchlight |  | move | Your pieces other than pawns can only move if they start or land next to one of your pawns. |
| 23 | Deer in the Headlights |  | move | You can't move pieces that are attacked on their own board. |
| 24 | Friendly Fire |  | move | Your pieces can only move to squares another of your pieces defends (on the board they land on). |
| 25 | Stand Your Ground |  | move | Your pieces can only capture while attacked on their own board. |
| 26 | Covering Fire |  | move | You can only capture a piece that two of your pieces could capture (on its board). |
| 27 | Lethal Attraction |  | move | A move can't take a piece farther from the nearest enemy king (on its board, and on the board it lands on). |
| 28 | Eat Your Vegetables |  | move | On a board where your opponent has more than 4 pawns, you can only capture pawns (and kings). |
| 29 | Femme Fatale |  | move | Only your queens can capture kings. |
| 30 | Unlucky |  | move | Each turn half of the squares are off limits to you, drawn at random (the same squares on every board). They show at the start of your turn. |

### 5 · Brutal (5): decides most games

| # | Drawback | 5D only | Enforced as | Rule |
|---|---|---|---|---|
| 1 | Always Check, It Might Be Mate |  | loss | You lose if you start your turn with a king attacked. |
| 2 | Noble Steed |  | move | Your pieces other than knights can only move while next to one of your knights (on their board). |
| 3 | Paper Crown | ✓ | loss | You lose if any king of yours is attacked at the start of your turn, or stands on an inactive timeline. |
| 4 | Frozen in Time | ✓ | move + loss | Your pieces never travel, and you lose if your opponent creates 2 timelines. |
| 5 | Pacifist |  | move | You can only capture kings, and pieces that moved next to one of your kings in your opponent's last turn. |

