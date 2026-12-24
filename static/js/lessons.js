// The tutorial's lessons (tutorial.js runs them; tests/tutorial.mjs plays every step through the
// rules core). A lesson is a list of steps; a step is one short message and one thing to do:
//   read     Continue when ready.
//   choose   pick an answer (`options`, `answer`). `predict`: a guess, not judged here; the next step
//            is the move that shows the answer, and its `ok` says it.
//   click    click a board or square (`targets`; `all`: every one of them).
//   play     an action on the board: `solution` (moves in 5DUCI notation, space separated) is
//            the expected one, and the only one accepted unless a `goal` judges the action
//            instead. `why` explains particular wrong moves, `wrong` any other. The learner
//            submits the action, as in a game. `reply` is the opponent's answer, played after it.
// A step with `at` [position, line] starts there; any other continues from the step before.
// `then` is an opponent action played as the step opens. `mark` points at things on the board:
// boards '(0T2w)', squares '(0T2w)a3', arrows '(0T3)a3>(0T2)a3' (the side to move's move),
// threats (red arrows, the other side's), and voids: places with no board. Text: **bold**.
// tests/tutorial.mjs holds every step to: no check and every timeline active as it opens,
// unless the step says `check` or `inactive`. A lesson with `flip` is played as Black.

/** A position of any size ('7x7', or '6x6 even') from its boards ('fen:l:t:c'). */
const sized = (size, ...boards) => `size ${size} fen ${boards.map((b) => `[${b}]`).join(' ')}`;
/** A 5×5 position from its boards ('fen:l:t:c'). */
const small = (...boards) => sized('5x5', ...boards);

// The opening position of the time lessons: a rook and king each.
const ROOKS = small('1r2k/5/5/5/R3K:0:1:w');
// Lesson 2's game up to the travel: White's rook went a1-a3 on turn 2 (so a3 is empty on that
// board), Black's rook b5-c5-c4.
const TRAVEL = '(0T1)e1d1 submit (0T1)b5c5 submit (0T2)a1a3 submit (0T2)c5c4 submit';
// ... and on: White's rook travels back to turn 2 (timeline L1); Black answers on L1 and sends
// its own rook back (timeline L-1).
const BRANCHED = `${TRAVEL} (0T3)a3(0T2)a3 submit (1T2)e5d5 (0T3)c4(0T2)c4 submit`;
// White leads by one timeline (Black has made none).
const LEAD = `${TRAVEL} (0T3)a3(0T2)a3 submit (1T2)e5d5 submit`;

// Single-timeline histories (turns 1-3, White to move on turn 3) and small multiverses for the
// piece lessons: a white piece, black knights to capture, kings out of the way.
const RB_PAST = small('4k/5/n4/5/R3K:0:1:w', '4k/5/n4/5/R2K1:0:1:b', '4k/2n2/5/5/R2K1:0:2:w', '4k/2n2/R4/5/3K1:0:2:b', '3k1/2n2/R4/5/3K1:0:3:w');
const RB_FIND = small('4k/5/n4/5/K4:0:1:w', '4k/5/n4/5/1K3:0:1:b', '4k/5/5/2n2/1K3:0:2:w', '4k/5/R4/2n2/1K3:0:2:b', '4k/5/R4/2n2/1K3:0:3:w');
// Three timelines on turn 3: L1 already ahead (turn 4), so L0 and L2 are the present (and
// L-1, ahead too, keeps L2 active).
const tl3 = (l0, l1, l2) => small('3k1/5/5/1K3/5:-1:4:w', `${l0}:0:3:w`, `${l1}:1:3:w`, `${l1}:1:3:b`, '3k1/5/5/1K3/5:1:4:w', `${l2}:2:3:w`);
const ROOK_L = tl3('4k/5/5/5/K1R2', '4k/5/5/1K3/5', '4k/5/5/5/K1n2');
const ROOK_BLOCKED = tl3('4k/5/5/5/K1R2', '4k/5/5/1K3/2B2', '4k/5/5/5/K1n2');
const Q_LINE = tl3('4k/5/5/5/K1Q2', '4k/5/5/1K3/5', '4k/5/5/5/K1n2');
const B_RL = tl3('4k/5/5/5/K1B2', '4k/5/5/1K3/5', '4k/5/2n2/5/K4');
const B_ONE = small('3k1/5/2B2/5/K4:0:1:w', '3k1/5/2B2/5/1K3:0:1:b', '3k1/5/2Bn1/5/1K3:0:2:w', '3k1/5/2Bn1/5/K4:0:2:b', '3k1/5/2B2/5/K3n:0:3:w');
const B_TWO = small('3k1/5/2B1n/5/K4:0:1:w', '3k1/5/2B1n/5/1K3:0:1:b', '3k1/2n2/2B2/5/1K3:0:2:w', '3k1/2n2/2B2/5/K4:0:2:b', '3k1/2n2/2B2/5/K4:0:3:w');
// A second timeline whose turn-2 board holds the target, its newest board Black's (turn 3).
const withL1 = (piece, sq, l1) => small(`3k1/5/${sq}/5/K4:0:1:w`, `3k1/5/${sq}/5/1K3:0:1:b`, `3k1/5/${sq}/5/1K3:0:2:w`, `3k1/5/${sq}/5/K4:0:2:b`, `3k1/5/${sq}/5/K4:0:3:w`,
  `4k/5/${l1}/5/K4:1:2:w`, `4k/5/${l1}/5/1K3:1:2:b`, '4k/5/5/5/1K3:1:3:w', '3k1/5/5/5/1K3:1:3:b').replaceAll('@', piece);
const B_TL = withL1('B', '2@2', '2n2');
const q3 = (p) => small(`4k/5/5/2${p}2/K4:0:1:w`, `4k/5/5/2${p}2/1K3:0:1:b`, `4k/5/3n1/2${p}2/1K3:0:2:w`, `4k/5/3n1/2${p}2/K4:0:2:b`, `4k/5/5/2${p}2/K3n:0:3:w`);
const q4 = (p) => small(`4k/5/5/2${p}2/K4:0:1:w`, `4k/5/5/2${p}2/1K3:0:1:b`, `4k/5/5/2${p}2/1K3:0:2:w`, `4k/5/5/2${p}2/K4:0:2:b`, `4k/5/5/2${p}2/K4:0:3:w`,
  '4k/5/3n1/5/K4:1:2:w', '4k/5/3n1/5/1K3:1:2:b', '4k/5/5/5/1K3:1:3:w', '3k1/5/5/5/1K3:1:3:b');
const Q_THREE = q3('Q');
const Q_FOUR = q4('Q');
const K_GUARD = small('4k/5/5/5/2K2:0:1:w', '4k/5/5/5/3r1:1:1:w', '4k/5/5/5/3r1:1:1:b');
const N_PAST = small('k4/5/5/1Nn2/3K1:0:1:w', 'k4/5/5/1Nn2/2K2:0:1:b', 'k4/5/5/1N1n1/2K2:0:2:w', 'k4/5/5/1N1n1/3K1:0:2:b', 'k4/5/5/1N3/3K1:0:3:w');
const N_TL = small('k4/5/5/1N3/3K1:0:1:w', 'k4/5/5/1N3/2K2:0:1:b', 'k4/5/5/1N3/2K2:0:2:w', 'k4/5/5/1N3/3K1:0:2:b', 'k4/5/5/1N3/3K1:0:3:w',
  'k4/5/5/1n3/4K:1:1:w', 'k4/5/5/1n3/4K:1:1:b', 'k4/5/5/5/4K:1:2:w', 'k4/5/5/5/4K:1:2:b', 'k4/5/5/5/4K:1:3:w', '1k3/5/5/5/4K:1:3:b');
const N_VOID = small('4k/5/5/5/1NK2:0:1:w', '4k/5/5/5/1N1K1:0:1:b', '3k1/5/5/5/1N1K1:0:2:w', '3k1/5/5/5/1NK2:0:2:b', '4k/5/5/5/1NK2:0:3:w',
  '4k/5/5/5/2K2:-1:4:w', '4k/5/5/5/2K2:1:4:w', '4k/5/5/5/n2K1:2:2:w', '4k/5/5/5/n2K1:2:2:b', '4k/5/5/5/n2K1:2:3:w');
const P_CAPTURE = small('4k/5/2P2/5/K4:0:1:w', '4k/5/2P2/5/1K3:0:1:b', '4k/5/2P2/5/1K3:0:2:w', '4k/5/2P2/5/K4:0:2:b', '4k/5/2P2/5/K4:0:3:w',
  '4k/5/2n2/5/K4:-1:2:w', '4k/5/2n2/5/1K3:-1:2:b', '4k/5/5/5/1K3:-1:3:w', '3k1/5/5/5/1K3:-1:3:b');
// A black rook on L1 attacks the white king on L0 across timelines.
const CHECK = small('4k/5/2N2/5/2K2:0:1:w', '3k1/5/5/5/B1r2:1:1:w');
// White's king left e1 on turn 2; Black's rook has reached e1 since and can slide back to turn 1.
// A black piece travels only to the boards where Black is to move: that is, back over (0T2b),
// where the king has already left e1 (the white-to-move board of turn 2, where it still stands,
// is not on the way), to (0T1b), where it is still on e1.
const TIME_CHECK = '(0T1)a1a2 submit (0T1)a4e4 submit (0T2)e1d2 submit (0T2)e4e1 submit';
// The 5D game's "Tricky Checkmates 3" (two even timelines, +0 and -0): mate by making Black
// play both, where its only piece on +0 is a pawn.
const TRICKY = 'size 5x5 even fen [5/p*4/5/5/P*P*3:+0:1:w] [4k*/5/5/K4/1B3:-0:1:w]';
const FAIRY_PRINCESS = B_ONE.replace(/B/g, 'S');
const FAIRY_UNICORN = q3('U');
const FAIRY_DRAGON = q4('D');
const FAIRY_ROYAL = small('1k3/5/2Y2/5/2r2:0:1:w');
const FAIRY_COMMON = small('4k/5/2C2/K4/2r2:0:1:w');
const FAIRY_BRAWN = small('4k/5/3n1/5/K4:-1:1:w', '4k/5/2W2/5/K4:0:1:w');
// A brawn on c3 and a knight on c4 on turn 1; on turn 2 the brawn can take the knight's past self:
// one rank forward and one turn back.
const FAIRY_BRAWN_TIME = small('4k/2n2/2W2/5/K4:0:1:w', '4k/2n2/2W2/5/1K3:0:1:b', '3k1/2n2/2W2/5/1K3:0:2:w');

// Openings and tactics: positions and games from Los Bro SPQR's tactics guide (5DCH). Kairos
// checked the f7 lines (depth 10-14): after 5...Kxf7 White is about +3; Black's only way out of
// the first pattern's mate is a travel (a softmate), and it is still mate in 3.
const T0 = 'Standard - Turn Zero';
/** The moves of a game as a lesson line: each action, then submit. */
const line = (...actions) => actions.map((a) => `${a} submit`).join(' ');
// The f7 sac's usual setup: queen on b3 and bishop on b5, both aiming at f7.
const F7_SETUP = line('(0T1)e2e3', '(0T1)g8f6', '(0T2)c2c3', '(0T2)g7g6', '(0T3)d1b3', '(0T3)e7e6', '(0T4)f1b5', '(0T4)c7c6');
const F7_TAKEN = `${F7_SETUP} ${line('(0T5)b3(0T1)f7', '(1T1)e8f7')}`;
// The first pattern, up to the queen's check on b3 (mate on L1's board).
const F7_SOFTMATE = `${F7_TAKEN} ${line('(1T2)g1h3', '(1T2)g8f6', '(1T3)h3g5', '(1T3)f7e8', '(1T4)c2c3', '(1T4)d7d5', '(1T5)d1b3')}`;
// The bishop's f7 sac (Los Bro's game): queens traded, the f-pawn on f4 and a knight on f3, so the
// bishop's path up the f-file and back in time crosses only empty squares of White's boards.
const F7_BISHOP = line('(0T1)e2e3', '(0T1)e7e6', '(0T2)d1f3', '(0T2)d8f6', '(0T3)f3f6', '(0T3)g7f6', '(0T4)f2f4', '(0T4)b8c6',
  '(0T5)g1f3', '(0T5)f8d6', '(0T6)g2g3', '(0T6)g8h6');
// Defences: d5 on the queen's path; the queen on b6, ready to defend (or to counter on f2).
const F7_BLOCKED = line('(0T1)g1f3', '(0T1)g8f6', '(0T2)c2c3', '(0T2)d7d5', '(0T3)d1b3', '(0T3)c7c6', '(0T4)d2d4', '(0T4)c8f5');
const F7_PARALLEL = line('(0T1)g1f3', '(0T1)g8f6', '(0T2)c2c3', '(0T2)e7e6', '(0T3)d1b3', '(0T3)c7c6', '(0T4)d2d4', '(0T4)d8b6',
  '(0T5)b3(0T1)f7', '(1T1)e8f7', '(1T2)g1h3', '(1T2)g8f6', '(1T3)h3g5', '(1T3)f7e8', '(1T4)c2c3');
const F7_DANRELLE = line('(0T1)g1f3', '(0T1)g8f6', '(0T2)c2c3', '(0T2)c7c6', '(0T3)d1b3', '(0T3)d8b6', '(0T4)d2d4', '(0T4)d7d5',
  '(0T5)b3(0T1)f7', '(1T1)e8f7', '(1T2)g1h3', '(1T2)e7e6', '(1T3)e2e3', '(1T3)d8h4', '(1T4)d1f3');
// Self recapture: the black bishop on e3 can reach back to its own past square.
const SELF_RECAPTURE = small('4k*/p*4/4b/P*4/1K*2N:0:1:w', '4k*/p*4/4b/P*4/K*3N:0:1:b', '4k*/5/p3b/P*4/K*3N:0:2:w');
const STALL_CHECK = sized('7x7', '3B1k*1/3p*p*1p*/5p1/n6/1p2NnN/p1p4/2K*4:0:1:w');
const DOOR = line('(0T1)e2e3', '(0T1)g8f6', '(0T2)c2c3', '(0T2)d7d5', '(0T3)g1f3', '(0T3)c8f5');
const PHASING = sized('7x7', '7/p*p*p*kp*1p*/5p1/3P3/4PP1/P*P*B3P*/1K*5:0:1:w');
const PHASING_OPEN = line('(0T1)f3f4', '(0T1)a6a5', '(0T2)d4d5', '(0T2)c6c5');
// Los Bro's second phasing position: the bishop, boxed in by its dragons, mates the king's turn-1
// self on f5 once the f-pawn has jumped to f4 and enough turns have passed (four back from turn 5).
const PHASING_WAIT = sized('7x7', '7/p*p*p*4/5k1/7/7/4DP*D/1K*3B1:0:1:w');
const PHASING_WAIT_START = line('(0T1)b1c2', '(0T1)f5e6');
// Tchaikovsky: Black castled on turn 1; White's bishop reached g5 since.
const TCHAIKOVSKY = sized('8x8', 'r*nb1k*2r*/p*p*1p*1p*p*p*/2p1p3/8/3P4/2P2N2/P*P*2P*P*P*P*/R*1B1K*2R*:0:0:b');
const TCHAIKOVSKY_CASTLED = line('(0T0)a7a5', '(0T1)a2a3', '(0T1)e8g8', '(0T2)c1g5', '(0T2)b7b6');
const TCHAIKOVSKY_FORCED = sized('6x6', 'r*2r*k*1/p*2p*bp*/1p2p1/1P4/P*BP*3/1K*R*1N1:0:1:w');
const TCHAIKOVSKY_AUTO = sized('7x7', '1r*1k*3/p*1p*1p*p*q/2Qp1n1/7/2PP3/P*1B1P*P*P*/R*2K*2R*:0:1:w');
const TCHAIKOVSKY_MATE2 = sized('7x7', '3knb1/1pp1p2/p2p1p1/b2Q1B1/2PP3/q1P1P2/3KB2:0:1:w');
const TCHAIKOVSKY_DOUBLE = sized('7x7', 'r*2k*b2/1p*p*1p*2/3p3/n6/2BbQC1/P*P*q3P*/K*5N:0:1:w');
const SMOTHERED = sized('6x6', '1qr*1nk*/p*p*2p*p*/6/2PN2/P*P*4/K*1B3:0:1:w', '1qr*1nk*/p*p*2p*p*/6/2PNB1/P*P*4/K*5:0:1:b', '2r*1nk*/p*p*2p*p*/6/2PNq1/P*P*4/K*5:0:2:w');
// Time trap: two even timelines (+0 and -0).
const TIME_TRAP = sized('6x6 even', '1k*1n2/p*p*p*p*2/6/3Q2/P*P*P*3/1K*4:+0:1:w', '1k*4/p*p*p*1p*q/5p/3Nq1/P*P*P*2n/1K*4:-0:1:w');
const TIME_TRAP_QUEEN = sized('6x6 even', '1k*4/1p*p*3/3p2/1P4/P*1P*3/1K*N3:+0:1:w', '3k*2/2p*1p*1/3pq1/BP4/P*1P*3/1K*4:-0:1:w');
// Multitimeline checks (positions by Los Bro SPQR, 6x6, four timelines, White to move on L2).
// One move on L2's single board (the present) checks the king on L-1 along a line through the
// timelines: a bishop d2-c3 (L2 to L-1, timeline and rank: a long diagonal); a queen c1-a3
// through timeline, file and rank (a triagonal); and, with a longer history, through timeline,
// turn, file and rank (a quadragonal).
const MULTI_DIAGONAL = sized('6x6 odd', '2k*3/1p*1p*2/2p3/6/1P*1P*2/2K*3:0:1:w', '2k*3/1p*1p*2/2p3/6/1P*1P*2/2K*3:0:1:b', '2k*3/1p*4/2pp2/6/1P*1P*2/2K*3:0:2:w',
  '1k*4/1p*1p*2/2p3/6/1P*P*P*2/2K*3:-1:1:w', '1k*4/1p*1p*2/2p3/2P3/1P*1P*2/2K*3:-1:1:b', '2k*3/1p*1p*2/2p3/2P3/1P*1P*2/2K*3:-1:2:w',
  '2k*3/1p*p*p*2/6/6/1P*1P*2/3K*2:1:1:w', '2k*3/1p*p*p*2/6/6/1P*1P*2/2K*3:1:1:b', '3k*2/1p*p*p*2/6/6/1P*1P*2/2K*3:1:2:w',
  '2k*3/1p*1p*2/2p3/6/1P*1B2/2K*3:2:1:w');
const MULTI_TRIAGONAL = sized('6x6 odd', '4k*1/p*p*1p*p*1/2p3/2P3/3P*2/3K*2:0:1:w', '4k*1/p*p*1p*p*1/2p3/2P3/3P*2/2K*3:0:1:b', '4k*1/1p*1p*p*1/p1p3/2P3/3P*2/2K*3:0:2:w',
  '4k*1/p*p*1p*p*1/2p3/2P3/3P*2/3K*2:-1:1:w', '4k*1/p*p*1p*p*1/2p3/2P3/3P*2/2K*3:-1:1:b', '3k*2/p*p*1p*p*1/2p3/2P3/3P*2/2K*3:-1:2:w',
  '4k*1/p*2p*p*1/2p3/2P3/3P*2/3K*2:1:1:w', '4k*1/p*2p*p*1/2p3/2P3/3P*2/2K*3:1:1:b',
  '4k*1/p*2p*p*1/2p3/2P3/2P*P*P*q/2QK*2:2:1:w');
const MULTI_QUADRAGONAL = sized('6x6 odd', '4k*1/p*p*1p*p*1/2p3/2P3/3P*2/3K*2:0:1:w', '4k*1/p*p*1p*p*1/2p3/2P3/3P*2/2K*3:0:1:b', '4k*1/1p*1p*p*1/p1p3/2P3/3P*2/2K*3:0:2:w',
  '4k*1/1p*1p*p*1/p1p3/2P3/3P*2/2K*3:0:2:b', '4k*1/1p*1p*p*1/p1p3/2P3/3P*2/2K*3:0:3:w', '4k*1/1p*1p*p*1/2p3/p1P3/3P*2/2K*3:0:3:b',
  '4k*1/1p*1p*p*1/2p3/p1P3/2KP*2/6:0:4:w', '4k*1/1p*1p*p*1/2p3/p1P3/3P*2/3K*2:-1:1:w', '4k*1/1p*1p*p*1/2p3/p1P3/3P*2/2K*3:-1:1:b',
  '4k*1/1p*1p*p*1/2p3/2P3/p2P*2/2K*3:-1:2:w', '4k*1/1p*1p*p*1/2p3/2P3/p1KP*2/6:-1:2:b', '3k*2/1p*1p*p*1/2p3/2P3/p1KP*2/6:-1:3:w',
  '3k*2/1p*1p*p*1/2p3/2PP2/p1K3/6:-1:3:b', '3k*2/1p*1p*p*1/2p3/2PP2/2K3/q5:-1:4:w', '3k*2/1p*1p*p*1/2p3/2PP2/3K2/q5:-1:4:b',
  '3k*2/3p*p*1/2p3/2P3/q1KP*2/6:-1:5:w', '4k*1/p*2p*p*1/2p3/2P3/3P*2/3K*2:1:1:w', '4k*1/p*2p*p*1/2p3/2P3/2KP*2/6:1:1:b',
  '4k*1/3p*p*1/2p3/p1P3/2KP*2/6:1:2:w', '4k*1/3p*p*1/2p3/p1P3/3P*2/3K*2:1:2:b', '4k*1/3p*p*1/2p3/2P3/p2P*2/3K*2:1:3:w',
  '4k*1/p*2p*p*1/2p3/2P3/2P*P*P*q/2QK*2:2:1:w');

// The Jurassic rook: positions by Los Bro SPQR, their waiting moves cut to at most 14 boards so
// they can be read. Kairos checked the short versions. FIRST: only turn 1 wins. SAFE: every other
// travel or rook move is checkmate in one, turn 0 checkmates. DUEL: Rxe6+, Re5+ and the travel
// win; Re5 at once loses to Rc4+. LATE: staying or landing on turn 6 is checkmate in 3-4, landing
// on turns 1-2 is about even, turns 3-5 lose. Its L-1 starts on the present's turn, so its
// bishop and pawn are seen at once (the king steps d2-c1: on c1 earlier it would be in check).
const JURASSIC_FIRST = small('4k*/3r1/5/1R3/K*4:0:1:w');
const JURASSIC_FIRST_LINE = line('(0T1)b2a2', '(0T1)d4e4', '(0T2)a2b2', '(0T2)e4d4', '(0T3)b2a2', '(0T3)d4e4', '(0T4)a2b2', '(0T4)e4d4', '(0T5)b2e2', '(0T5)e5d5');
const JURASSIC_SAFE = sized('6x6', '6/2Q3/4k1/6/6/K*5:0:0:w', '3r*k*1/1n2b1/3b2/6/DD2n1/K*D3R*:0:0:b', '3r*k*1/1n2b1/3b2/6/DD2n1/K*D3R*:0:1:w');
const JURASSIC_SAFE_LINE = line('(0T1)f1f2', '(0T1)d6c6', '(0T2)f2f1', '(0T2)c6d6', '(0T3)f1e1', '(0T3)d6c6');
const JURASSIC_DUEL = sized('6x6', '1k*2p1/4rp*/6/6/R5/PPK*3:0:1:w');
const JURASSIC_DUEL_LINE = line('(0T1)a2a3', '(0T1)e5b5', '(0T2)a3e3', '(0T2)b5a5', '(0T3)e3e1', '(0T3)a5a4', '(0T4)e1e2', '(0T4)a4a5', '(0T5)e2e1', '(0T5)a5a4');
const JURASSIC_LATE = sized('6x6', 'p3r1/k1p*3/1pPp2/3Pp1/P*P*2P*1/2K*2R:0:1:w', '6/6/6/6/pP*1K2/1b4:-1:7:w',
  '6/6/6/6/pP*1K2/1b4:-1:7:b', '6/6/6/6/pP*1K2/1b4:-1:8:w', '6/6/6/6/pP*4/1bK3:-1:8:b');
const JURASSIC_LATE_LINE = line('(0T1)b2b3', '(0T1)a5b6', '(0T2)f1f3', '(0T2)a6a5', '(0T3)f3f1', '(0T3)a5a4', '(0T4)f1f3', '(0T4)a4a3', '(0T5)f3f1', '(0T5)b6a5', '(0T6)f1f5', '(0T6)e6c6');

/** Goals: each judges a submitted action ({moves, before, after}): true, or why not. */
export const goals = {
  /** Any complete action. */
  any: () => true,
  /** One of the moves ends on square `sq` ('(1T3w)c1' or '(1T3)c1'). */
  to: (sq, why) => ({ moves }) => moves.some((m) => sameSquare(m.to, sq)) || why || 'Not quite: look again at the marked target.',
  /** The action includes move `lan`. */
  has: (lan, why) => ({ moves }) => moves.some((m) => moveLan(m) === lan) || why,
  /** Checkmate. */
  mate: (why) => Object.assign(({ after }) => after.status === 'checkmate' || (after.status === 'stalemate'
    ? 'Stalemate! Black has no move, but isn’t in check: that’s only a draw.' : why || 'Not checkmate: Black still has a way out.'),
  // The tutorial answers a miss by playing the opponent's escape (the move that shows why).
  { mate: true }),
};

/**
 * The levels of the lesson list: the basics are all a new player needs, and the list says so, so
 * that nobody feels they must finish the tactics before a first game (Los Bro SPQR's suggestion).
 */
export const LEVELS = [
  { key: 'basics', name: 'Basics', blurb: 'All the rules you need to play your first game.' },
  { key: 'intermediate', name: 'Intermediate', blurb: 'Tactics to raise your level once you know the rules. No hurry: play some games first.' },
  { key: 'extra', name: 'Extra', blurb: 'Pieces that only some variants use.' },
];

/** The sections of each level (after lichess.org/learn's), in order; LESSONS keeps the same order. */
export const CATEGORIES = [
  { key: 'multiverse', level: 'basics', name: 'The multiverse', blurb: 'How boards, time and timelines work: the rules of the board itself.' },
  { key: 'pieces', level: 'basics', name: 'The pieces', blurb: 'How each piece moves through the four dimensions.' },
  { key: 'fundamentals', level: 'basics', name: 'Fundamentals', blurb: 'Check, checkmate and stalemate across time.' },
  { key: 'tactics', level: 'intermediate', name: 'Tactics', blurb: 'The 5D tactics the community has named: Tchaikovskys, closing the door, phasing, Jurassics and more.' },
  { key: 'f7', level: 'intermediate', name: 'The f7 sac', blurb: 'A common tactic threat in the opening: how it wins, and the three ways to stop it.' },
  { key: 'advanced', level: 'extra', name: 'Fairy pieces', blurb: 'The fairy pieces of the 5D game’s variants.' },
];

export const LESSONS = [
  {
    id: 'boards', title: 'Boards in time', blurb: 'Every move makes a new board.',
    recap: [
      'Every move makes a new board. The old one stays, as history.',
      'Time (T) runs left to right. Each turn has a White board, then a Black board.',
      'You move on the newest board, then press Submit.',
    ],
    steps: [
      {
        type: 'play', at: [small('4k/5/5/5/R3K:0:1:w')],
        say: 'It starts as ordinary chess. Move your rook up to **a4**.',
        mark: { arrows: ['(0T1)a1>(0T1)a4'] },
        solution: '(0T1)a1a4',
        wrong: 'Select the rook on a1, then click a4.',
        ok: 'Your move didn’t change the board. It made a **new board** to the right. Black’s reply made another.',
        reply: '(0T1)e5d5',
      },
      {
        type: 'click', say: 'Click the board just after your rook move.',
        targets: ['(0T1b)'],
        wrong: 'Look for the first board where your rook stands on a4.',
        ok: 'Its **dark frame** means Black was to move on it. Light frames are White’s.',
      },
      {
        type: 'click', say: 'You can only move on the **newest** board. Click it.',
        targets: ['(0T2w)'],
        wrong: 'That board is history: it already happened, and it can’t change.',
        ok: 'A **blue outline** marks the boards you can move on.',
      },
      {
        type: 'play', say: 'Move your king up to **e2**.',
        solution: '(0T2)e1e2', reply: '(0T2)d5c5',
        wrong: 'Your king is on e1, on the newest board. Move it one square up.',
        ok: 'Every turn ends with **Submit**, even a single move: in 5D chess you often play on several boards first.',
      },
      {
        type: 'choose', say: 'Turns are numbered along the top: T1, T2, T3. Could you still move on a turn-1 board?',
        options: ['Yes, any board I like', 'No, turn 1 is history'], answer: 1,
        ok: 'This row of boards is a **timeline**: the game’s history, read left to right.',
      },
    ],
  },
  {
    id: 'travel', title: 'Travelling in time', blurb: 'Move into the past, and a new timeline appears.',
    recap: [
      'Pieces move through time (T) as well as across the board.',
      'Moving into the past never changes it: a new timeline branches off instead.',
      'Your timelines appear below the first one, your opponent’s above. Up and down is the L direction.',
    ],
    steps: [
      {
        type: 'choose', at: [ROOKS, TRAVEL], predict: true,
        say: 'Pieces can travel back in time! If your rook jumps back one turn, what happens to that old board?',
        mark: { arrows: ['(0T3)a3>(0T2)a3'] },
        options: ['It changes: the rook appears on it', 'It stays as it was; a copy branches off', 'Nothing: you can’t do that'], answer: 1,
        ok: 'Let’s find out.',
      },
      {
        type: 'play', say: 'Time is just one more direction, called **T**. Move your rook one turn back, to the marked square.',
        mark: { arrows: ['(0T3)a3>(0T2)a3'], squares: ['(0T2w)a3'] },
        solution: '(0T3)a3(0T2)a3',
        why: { '(0T3)a3(0T1)a3': 'That’s two turns back. Go back just one turn, to turn 2.' },
        wrong: 'Select the rook, then click the dot on the turn-2 board.',
        ok: 'The past stayed as it was. Instead a **new timeline** branched off below, where your rook arrived from the future.',
      },
      {
        type: 'click', say: 'Your rook met its younger self! Click the board with two white rooks.',
        targets: ['(1T2b)'],
        wrong: 'Look in the new row, below the first one.',
        ok: 'That’s the new timeline, **L1**. The first one is L0. The old L0 board still has one rook.',
      },
      {
        type: 'read', say: 'Up and down, between timelines, is the fourth direction: **L**. Timelines you make appear **below**; your opponent’s appear **above**.',
        mark: { boards: ['(1T2b)'] },
      },
      {
        type: 'click', then: '(1T2)e5d5 (0T3)c4(0T2)c4',
        say: 'Black travelled back too, with its rook. Click a board of the timeline Black just made.',
        targets: ['(-1T3w)'],
        wrong: 'Black’s new timeline is above the first one.',
        ok: 'Black’s timeline, **L−1**, is above. Black’s rook met its younger self, too.',
      },
      {
        type: 'choose', say: 'Quick check: why did the new timelines appear?',
        options: ['A piece moved onto a board in the past', 'Someone captured a piece', 'Every turn makes one'], answer: 0,
        ok: 'Travel into the past branches a new timeline. The old one carries on as before.',
      },
    ],
  },
  {
    id: 'present', title: 'The present', blurb: 'Which boards you must play, and which you may.',
    recap: [
      'The present is the earliest turn where a timeline is waiting for a move.',
      'You must play every board in the present (solid outline). Boards ahead are optional (dashed).',
      'A move into the past drags the present back: your opponent must answer there first.',
    ],
    steps: [
      {
        type: 'read', at: [ROOKS, BRANCHED],
        say: 'The shaded column is **the present**: the earliest turn where a timeline is waiting. Here it is turn 3.',
        mark: { boards: ['(1T3w)', '(-1T3w)'] },
      },
      {
        type: 'click', all: true,
        say: 'You must move on **every** board in the present. Click both of yours.',
        targets: ['(1T3w)', '(-1T3w)'],
        why: { '(0T4w)': 'That board is **ahead** of the present: optional, so its outline is dashed.' },
        wrong: 'That one is history. Look in the shaded column.',
        ok: 'Both found. Boards ahead of the present, like the one on L0, are optional.',
      },
      {
        type: 'play', goal: goals.any,
        say: 'Play one move on each of those two boards, then press **Submit**.',
        solution: '(1T3)a1b1 (-1T3)d1e1',
        wrong: 'Play on the boards in the shaded column.',
        ok: 'That’s one full turn: a move on every board in the present.',
      },
      {
        type: 'choose', at: [ROOKS, `${TRAVEL} (0T3)a3b3 submit (0T3)c4c5 submit`], predict: true,
        say: 'One timeline, turn 4. If your rook travels back to turn 2, where will the present be?',
        mark: { arrows: ['(0T4)b3>(0T2)b3'] },
        options: ['Still at turn 4', 'Back at turn 2'], answer: 1,
        ok: 'Try it and watch the shaded column.',
      },
      {
        type: 'play', say: 'Move your rook two turns back in time.',
        solution: '(0T4)b3(0T2)b3',
        why: { '(0T4)b3(0T3)b3': 'That’s one turn back. Go back two, to turn 2.', '(0T4)b3(0T1)b3': 'That’s three turns back. Go back two, to turn 2.' },
        wrong: 'Select the rook and pick the dot on the turn-2 board.',
        ok: 'The present jumped back to turn 2: Black must answer there first. This is called **stalling**.',
      },
    ],
  },
  {
    id: 'between', title: 'Between timelines', blurb: 'Jump to other timelines, and meet the void.',
    recap: [
      'Pieces move up and down to other timelines: the L direction.',
      'Landing on the newest board of a timeline makes no new timeline, and plays both boards at once.',
      'Landing on an older board makes a new timeline.',
      'Where there is no board (the void), pieces can’t land or pass.',
    ],
    steps: [
      {
        type: 'play', at: [ROOKS, BRANCHED],
        say: 'Jump your rook from L1 up to a1 on **L−1**, two timelines up.',
        mark: { arrows: ['(1T3)a1>(-1T3)a1'] },
        solution: '(1T3)a1(-1T3)a1',
        why: { '(1T3)a1(0T3)a1': 'That stops on L0. Go one timeline further, to L−1.' },
        wrong: 'Select the rook on a1 of L1 and pick the dot on L−1.',
        ok: 'No new timeline: that board was the newest of its row. And one move played **both** boards!',
      },
      {
        type: 'choose', at: [ROOKS, BRANCHED], predict: true,
        say: 'What if the rook stops on L0 instead? Its turn-3 board is history now.',
        mark: { arrows: ['(1T3)a1>(0T3)a1'] },
        options: ['It just arrives there', 'A new timeline branches off'], answer: 1,
        ok: 'Try it.',
      },
      {
        type: 'play',
        goal: goals.has('(1T3)a1(0T3)a1', 'Jump the rook from L1 to a1 on L0.'),
        say: 'Jump the rook to L0, play any move on L−1, then press Submit.',
        mark: { arrows: ['(1T3)a1>(0T3)a1'] },
        solution: '(1T3)a1(0T3)a1 (-1T3)d1e1',
        ok: 'A new timeline, **L2**, branched from that old board. Any jump into the past does this.',
      },
      {
        type: 'choose', at: [ROOKS, BRANCHED],
        say: 'L1 began on turn 2: before that it has **no boards**. Can the rook on L1 go back to turn 1?',
        mark: { voids: ['(1T1w)', '(1T2w)'], squares: ['(1T3w)a3'] },
        options: ['Yes, back one turn', 'No: there is nothing there'], answer: 1,
        ok: 'Where there is no board is called **the void**. Pieces can’t land in it.',
      },
      {
        type: 'choose',
        at: [small('4k/5/5/5/R3K:0:1:w', '4k/5/5/5/R2K1:0:1:b', '3k1/5/5/5/R2K1:0:2:w', '3k1/5/5/5/R1K2:0:2:b', '4k/5/5/5/R1K2:0:3:w',
          '4k/5/5/5/2K2:-1:4:w', '4k/5/5/5/2K2:1:4:w', '4k/5/5/5/n1K2:2:2:w', '4k/5/5/5/n2K1:2:2:b', '4k/5/5/5/n2K1:2:3:w')],
        say: 'Can your rook on L0 capture the knight on **L2**, two timelines down?',
        mark: { voids: ['(1T3w)'], arrows: ['(0T3)a1>(2T3)a1'] },
        options: ['Yes, straight down', 'No: L1 has no board on its way'], answer: 1,
        ok: 'The void blocks a path like the edge of the board. (Only knights jump over it.)',
      },
    ],
  },
  {
    id: 'active', title: 'Active timelines', blurb: 'Why branching is limited.',
    recap: [
      'Each side may lead by one timeline at most.',
      'Extra timelines are inactive: faded, they don’t hold the present back, and nobody has to play them.',
      'The game simply moves on without them; once the other side catches up, they become active again.',
    ],
    steps: [
      {
        type: 'read', at: [ROOKS, LEAD],
        say: 'You have made one timeline (L1); Black has made none. Each side may **lead by one** timeline at most.',
        mark: { boards: ['(1T3w)'] },
      },
      {
        type: 'choose', predict: true,
        say: 'You already lead by one. What happens to a second new timeline?',
        options: ['It works just like the first', 'It is **inactive**: it doesn’t count yet'], answer: 1,
        ok: 'Let’s make one and see.',
      },
      {
        type: 'play', say: 'Jump the rook from L1 to a1 on L0’s older board, making a second timeline.',
        mark: { arrows: ['(1T3)a1>(0T3)a1'] },
        solution: '(1T3)a1(0T3)a1',
        wrong: 'Select the rook on a1 of L1 and pick the dot on L0.',
        ok: 'L2 is faded: **inactive**. It doesn’t count for the present, and nobody has to play on it.',
      },
      {
        type: 'read', inactive: true, then: '(0T3)c4c5 (1T3)d5e5',
        say: 'Black played only its two active boards and left L2 alone. The present moved on to turn 4 anyway.',
        mark: { boards: ['(0T4w)', '(1T4w)'] },
      },
      {
        type: 'click', all: true, inactive: true,
        say: 'Click every board you must play now.',
        targets: ['(0T4w)', '(1T4w)'],
        why: {
          '(2T3b)': 'L2 is inactive: nobody has to play it, so it doesn’t hold the present back.',
        },
        wrong: 'That one is history. Look in the shaded column.',
        ok: 'Just the two active boards. L2 waits, frozen, as long as it stays inactive.',
      },
      {
        type: 'read', at: [ROOKS, `${LEAD} (1T3)a1(0T3)a1 submit (0T3)c4c5 (1T3)d5e5 submit (0T4)d1e1 (1T4)d1e1 submit`],
        then: '(0T4)c5(0T3)c5 (1T4)e5d5 (2T3)e5d5',
        say: 'Now Black makes a timeline of its own (L−1). You lead by one again, so L2 is **active** and back in the present.',
        mark: { boards: ['(2T4w)', '(-1T4w)'] },
      },
      {
        type: 'choose', say: 'What is one reason for this rule?',
        options: ['Without it, you could dodge a huge number of attacks by branching into the past', 'To keep the screen tidy'], answer: 0,
        ok: 'Each new timeline can drag the present back, so without a limit a player could keep dodging for a very long time. (Not forever, since the board is finite, but a lot.) That is one reason for the rule; it also keeps the game from filling with timelines nobody has to play.',
      },
    ],
  },

  // ------------------------------------------------------------------ the pieces
  {
    id: 'rook', title: 'The rook', blurb: 'One dimension, any distance.', piece: 'rook', category: 'pieces',
    recap: [
      'Every square has four coordinates, the four dimensions: file, rank, turn (T) and timeline (L).',
      'A rook moves along exactly one dimension, as far as it likes.',
      'Pieces on its path block it, on the board, through time and across timelines.',
    ],
    steps: [
      {
        type: 'play', at: [RB_PAST],
        say: 'Four dimensions: file, rank, **turn** and **timeline**. A rook moves along one of them. Capture the knight two turns back.',
        mark: { arrows: ['(0T3)a3>(0T1)a3'] },
        solution: '(0T3)a3(0T1)a3',
        why: { '(0T3)a3(0T2)a3': 'One turn back, a3 is empty. Keep going: two turns back.' },
        wrong: 'The knight is on a3, two turns ago. Only the turn changes.',
        ok: 'Along the turn dimension. The capture in the past branched a new timeline, as always.',
      },
      {
        type: 'play', at: [ROOK_L],
        say: 'Along the timeline dimension now: capture the knight on **L2**, two timelines down.',
        solution: '(0T3)c1(2T3)c1',
        wrong: 'The knight is on c1 of L2: same square, same turn, two timelines down.',
        ok: 'Straight past L1, two timelines down. It played both boards, and L1 (ahead of the present) can wait.',
      },
      {
        type: 'choose', at: [ROOK_BLOCKED],
        say: 'Your bishop now stands on c1 of L1. Can the rook still reach the knight on L2?',
        mark: { squares: ['(1T3w)c1'], arrows: ['(0T3)c1>(2T3)c1'] },
        options: ['Yes, it jumps over', 'No: the bishop blocks the way'], answer: 1,
        ok: 'Pieces block a rook in every dimension, not only on the board.',
      },
      {
        type: 'play', at: [RB_FIND], goal: goals.to('(0T1)a3', 'That doesn’t capture. Find the knight that differs from your rook in one dimension only.'),
        say: 'Only one knight is within your rook’s reach. Capture it.',
        solution: '(0T3)a3(0T1)a3',
        ok: 'That knight differed from your rook in one dimension only: the turn.',
      },
      {
        type: 'choose', at: [RB_FIND], say: 'Your rook is on a3 of turn 3. Which of these is a rook move from there?',
        options: ['Same square, two turns back', 'One turn back and one file right', 'One timeline down and two squares up'], answer: 0,
        ok: 'The move you just made: one dimension, the turn. The other two change two dimensions at once: not rook moves.',
      },
    ],
  },
  {
    id: 'bishop', title: 'The bishop', blurb: 'Two dimensions, the same distance in each.', piece: 'bishop', category: 'pieces',
    recap: [
      'A bishop moves along exactly two dimensions at once, the same distance in each.',
      'Any two: file and rank (as in chess), file and turn, turn and timeline, rank and timeline...',
      'It can go as far as it likes, as long as nothing blocks it.',
    ],
    steps: [
      {
        type: 'play', at: [B_ONE],
        say: 'A **bishop** moves along two dimensions at once, the same distance in each. Capture: one turn back, one file right.',
        mark: { arrows: ['(0T3)c3>(0T2)d3'] },
        solution: '(0T3)c3(0T2)d3',
        wrong: 'The knight is one turn back, one file to the right.',
        ok: 'Turn and file, one step each.',
      },
      {
        type: 'play', at: [B_TWO],
        say: 'Bishops go further, too. Capture the knight **two** turns back and two files right.',
        solution: '(0T3)c3(0T1)e3',
        wrong: 'Two turns back, two files right: the knight on e3 on turn 1.',
        ok: 'Two and two: the same distance in both dimensions.',
      },
      {
        type: 'play', at: [B_TL],
        say: 'Same square, one turn back and one timeline down: two dimensions as well. Capture the knight.',
        solution: '(0T3)c3(1T2)c3',
        wrong: 'The knight is on c3 of L1, one turn back.',
        ok: 'Turn and timeline together. The capture branched a timeline, L2: faded, since you were already one ahead.',
      },
      {
        type: 'play', at: [B_RL],
        say: 'Now timeline and rank: capture the knight two timelines down, two squares up.',
        solution: '(0T3)c1(2T3)c3',
        wrong: 'The knight is on c3 of L2: two timelines down, two ranks up.',
        ok: 'Timeline and rank, two each.',
      },
      {
        type: 'choose', at: [B_TWO], say: 'A bishop goes two turns back. How far must it move in one other dimension?',
        options: ['One step', 'Exactly two steps', 'Any distance'], answer: 1,
        ok: 'Always the same distance in both of its dimensions.',
      },
    ],
  },
  {
    id: 'queen', title: 'The queen', blurb: 'Any number of dimensions at once.', piece: 'queen', category: 'pieces',
    recap: [
      'A queen moves along any number of dimensions at once (one, two, three or all four), the same distance in each.',
      'One dimension like a rook, two like a bishop, and three or four, which no other standard piece can.',
    ],
    steps: [
      {
        type: 'play', at: [Q_LINE],
        say: 'A **queen** moves along any number of dimensions, the same distance in each. One dimension, like a rook: capture on L2.',
        solution: '(0T3)c1(2T3)c1',
        wrong: 'Same square and turn, two timelines down.',
        ok: 'One dimension. Two (like a bishop) works too.',
      },
      {
        type: 'play', at: [Q_THREE],
        say: 'Three dimensions: capture the knight one turn back, one file right and one rank up.',
        mark: { arrows: ['(0T3)c2>(0T2)d3'] },
        solution: '(0T3)c2(0T2)d3',
        wrong: 'One turn back, one right, one up: the knight on d3 of turn 2.',
        ok: 'Three dimensions in one move.',
      },
      {
        type: 'play', at: [Q_FOUR],
        say: 'All **four**: capture the knight one turn back, one timeline down, one right and one up.',
        solution: '(0T3)c2(1T2)d3',
        wrong: 'The knight is on d3 of L1, one turn back.',
        ok: 'Every dimension at once. That’s why queens are so dangerous in 5D.',
      },
      {
        type: 'choose', at: [Q_THREE], say: 'Your queen is on c2 of turn 3. Which of these is **not** a queen move from there?',
        options: ['One turn back, one file right and one rank up', 'The same square, two turns back', 'One turn back and two files right'], answer: 2,
        ok: 'One turn and two files aren’t the same distance: that’s a knight move.',
      },
    ],
  },
  {
    id: 'king', title: 'The king', blurb: 'One step, in any dimensions.', piece: 'king', category: 'pieces',
    recap: [
      'A king steps once, along any number of dimensions at once.',
      'It never steps into check, wherever the attack comes from.',
      'Castling happens on one board only, as in chess.',
    ],
    steps: [
      {
        type: 'play', at: [small('4k/5/5/5/1K3:0:1:w', '4k/5/5/2n2/5:1:1:w')],
        say: 'A **king** steps once, in any dimensions at once. Capture the knight: one timeline down, one square up and right.',
        mark: { arrows: ['(0T1)b1>(1T1)c2'] },
        solution: '(0T1)b1(1T1)c2',
        wrong: 'Step to c2 on L1: timeline, file and rank, one step each.',
        ok: 'One step in three dimensions, and it played both boards.',
      },
      {
        type: 'choose', at: [K_GUARD],
        say: 'The black rook on L1 guards d1 across timelines. Can your king step to d1?',
        mark: { threats: ['(1T1w)d1>(0T1w)d1'] },
        options: ['Yes', 'No'], answer: 1,
        ok: 'A king never steps into check, whichever board the attack comes from.',
      },
      {
        type: 'play', say: 'Step your king to a safe square.',
        goal: goals.any, solution: '(0T1)c1b2',
        ok: 'Safe. Kings also castle only on one board, as in chess.',
      },
    ],
  },
  {
    id: 'knight', title: 'The knight', blurb: 'Two along one dimension, one along another.', piece: 'knight', category: 'pieces',
    recap: [
      'A knight moves two steps along one dimension and one step along another: any two of the four.',
      'It jumps: pieces in between don’t block it, and neither does the void.',
    ],
    steps: [
      {
        type: 'play', at: [N_PAST],
        say: 'A **knight** moves two steps along one dimension and one along another. Capture: one turn back, two files right.',
        mark: { arrows: ['(0T3)b2>(0T2)d2'] },
        solution: '(0T3)b2(0T2)d2',
        why: { '(0T3)b2(0T1)c2': 'That works too, but find the one that is one turn back and two files right.' },
        wrong: 'The knight on d2, one turn back, is two files right of yours.',
        ok: 'Two steps in file, one in time.',
      },
      {
        type: 'play', at: [N_PAST],
        say: 'Now the other knight: **two** turns back, one file right.',
        solution: '(0T3)b2(0T1)c2',
        why: { '(0T3)b2(0T2)d2': 'That one is one turn back, two files right. Find the other.' },
        wrong: 'The knight on c2 two turns back: two turns back, one file right.',
        ok: 'One step in file, two in time.',
      },
      {
        type: 'play', at: [N_TL],
        say: 'Time and timeline: capture on the same square, two turns back and one timeline down.',
        solution: '(0T3)b2(1T1)b2',
        wrong: 'The knight is on b2 of L1, two turns back.',
        ok: 'The board looks the same, but two dimensions changed.',
      },
      {
        type: 'play', at: [N_VOID],
        say: 'L1 has no board on turn 3: the void. Knights jump right over it. Capture the knight on L2.',
        mark: { voids: ['(1T3w)'] },
        solution: '(0T3)b1(2T3)a1',
        wrong: 'Two timelines down, one file left.',
        ok: 'Over the void! A rook could never pass there.',
      },
    ],
  },
  {
    id: 'pawn', title: 'The pawn', blurb: 'Forward up the board, and up the timelines.', piece: 'pawn', category: 'pieces',
    recap: [
      'A pawn moves forward: up the board, or one timeline toward the opponent’s (two on its first move, as on the board).',
      'It captures diagonally: on the board (file and rank), or through time (one turn back or ahead and one timeline forward). Never a mix, like turn and rank.',
      'It never moves straight through time, and promotes on the last rank. En passant works on a single board only.',
    ],
    steps: [
      {
        type: 'play', at: [small('4k/5/5/2P*2/K4:0:1:w')],
        say: 'On the board, pawns move as in chess: two squares on their first move. Push this one to **c4**.',
        solution: '(0T1)c2c4',
        why: { '(0T1)c2c3': 'One square works, but try the double step.' },
        wrong: 'Push the pawn two squares up.',
        ok: 'As in chess.',
      },
      {
        type: 'choose', at: [small('4k/5/5/5/K4:-1:1:w', '4k/5/2P2/5/K4:0:1:w')],
        say: 'Your opponent’s timelines are above, so for a white pawn, which way is forward across timelines?',
        options: ['Up, toward Black’s timelines', 'Down, toward White’s'], answer: 0,
        ok: 'Up: the same way it walks up its own board.',
      },
      {
        type: 'play', say: 'Move your pawn **forward one timeline**: to c3 on L−1, the same square.',
        mark: { arrows: ['(0T1)c3>(-1T1)c3'] },
        solution: '(0T1)c3(-1T1)c3',
        why: { '(0T1)c3c4': 'That’s forward on the board. Go up one timeline instead.' },
        wrong: 'Select the pawn and pick the dot on L−1.',
        ok: 'Forward through timelines. And again, one move played both boards.',
      },
      {
        type: 'play', at: [P_CAPTURE],
        say: 'Pawns capture **diagonally**: on the board (file and rank), or through time (turn and timeline). Capture the knight.',
        mark: { arrows: ['(0T3)c3>(-1T2)c3'] },
        solution: '(0T3)c3(-1T2)c3',
        wrong: 'The knight is one timeline up and one turn back.',
        ok: 'A diagonal capture through time and timeline.',
      },
      {
        type: 'choose', at: [P_CAPTURE], say: 'Could a pawn capture one turn back and one rank up?',
        options: ['Yes', 'No'], answer: 1,
        ok: 'Only file and rank, or turn and timeline: never a mix of the two pairs.',
      },
      {
        type: 'play', at: [small('5/1P3/4k/5/K4:0:1:w')],
        say: 'Pawns still promote on the last rank. Push this one to **b5**.',
        solution: '(0T1)b4b5',
        wrong: 'Push the pawn one square up.',
        ok: 'A new queen.',
      },
      {
        type: 'choose', say: 'Can a pawn move straight back in time, like a rook?',
        options: ['Yes', 'No, only forward'], answer: 1,
        ok: 'Pawns only go forward: up the board or up the timelines (diagonally, to capture).',
      },
    ],
  },

  // ------------------------------------------------------------------ fundamentals
  {
    id: 'check', title: 'Check across time', blurb: 'Threats come from any board.', category: 'fundamentals',
    recap: [
      'A king is in check when an enemy piece could capture it next turn, from any board.',
      'Escape as in chess: capture the attacker, move the king, or block (a piece in between, even on a board in between).',
      'You can’t end your turn with any king in check.',
    ],
    steps: [
      {
        type: 'read', at: [CHECK], check: true,
        say: '**Check!** The black rook on L1 could capture your king on L0, straight across timelines.',
        mark: { threats: ['(1T1w)c1>(0T1w)c1'] },
      },
      {
        type: 'play', check: true, say: 'Get out of check: capture the rook with your knight.',
        solution: '(0T1)c3(1T1)c1',
        wrong: 'Your knight can reach the rook: one timeline down, two squares down.',
        ok: 'Attacker gone. The jump also played both boards.',
      },
      {
        type: 'play', at: [CHECK], check: true,
        goal: ({ moves }) => moves.some((m) => moveLan(m).startsWith('(0T1)c1')) || 'Escape by moving the king this time.',
        say: 'Same check. This time step your **king** out of the rook’s line, play any move on L1, and Submit.',
        solution: '(0T1)c1d2 (1T1)a1b2',
        ok: 'Safe. A king can also escape by capturing across timelines.',
      },
      {
        type: 'choose', at: [CHECK], check: true,
        say: 'Could you ignore the check and just move other pieces?',
        options: ['Yes', 'No'], answer: 1,
        ok: 'Submit stays disabled while any king of yours could be captured.',
      },
    ],
  },
  {
    id: 'timecheck', title: 'Checks through time', blurb: 'Your king’s past self can be attacked too.', category: 'fundamentals',
    recap: [
      'A king on an older board can be captured too: a piece travelling back in time gives a check.',
      'That king is in the past: it can’t move, and nothing can be put on a past board to block.',
      'So checks through time are strong: usually only capturing the attacker helps.',
    ],
    steps: [
      {
        type: 'read', at: [small('4k/r4/5/5/R3K:0:1:w'), TIME_CHECK], check: true,
        say: 'Your king on d2 looks safe. But Black’s rook can slide back two turns, to boards where Black moves, and capture it **where it stood on turn 1**.',
      },
      {
        type: 'read', check: true,
        say: 'Black’s rook only visits boards where Black is to move (ringed). On turn 2 the king has already left e1 there. On turn 1 it hasn’t.',
        mark: { boards: ['(0T2b)', '(0T1b)'] },
      },
      {
        type: 'choose', check: true,
        say: 'How can you answer a check on your king’s past self?',
        options: ['Move that king away', 'Block the rook’s path', 'Capture the rook'], answer: 2,
        ok: 'The past is frozen: that king can’t move, and nothing can be put on a past board.',
      },
      {
        type: 'play', check: true, say: 'Capture the rook with your king.',
        solution: '(0T3)d2e1',
        wrong: 'Your king on d2 can take the rook on e1.',
        ok: 'The only legal move. Checks through time leave few answers: that makes them strong.',
      },
    ],
  },
  {
    id: 'mate', title: 'Checkmate', blurb: 'Leave no escape, in space or in time.', category: 'fundamentals',
    recap: [
      'Checkmate: in check, with no legal turn at all. You win.',
      'In 5D, kings can escape through time and across timelines; a checkmate must stop those too.',
    ],
    steps: [
      {
        type: 'play', at: [small('k4/5/K4/5/4R:0:1:w')], goal: goals.mate(),
        say: 'Checkmate in one move.',
        solution: '(0T1)e1e5',
        ok: 'Checkmate! On a single board with no past, it works just like chess.',
      },
      {
        type: 'play', at: [small('k4/5/5/K4/4R:0:1:w'), '(0T1)a2a3 submit (0T1)a5b5 submit (0T2)e1e2 submit (0T2)b5a5 submit'],
        say: 'Same idea, but this game has a past. Play **Re5** and watch.',
        mark: { arrows: ['(0T3)e2>(0T3)e5'] },
        solution: '(0T3)e2e5', reply: '(0T3)a5(0T2)a5',
        wrong: 'Move the rook up to e5.',
        ok: 'The king **escaped into the past**, where your rook wasn’t on the fifth rank yet. Not checkmate!',
      },
      {
        type: 'play', at: [small('k4/5/K4/5/5:0:1:w', '3RR/5/K4/5/4n:1:1:w')], goal: goals.mate(),
        say: 'Checkmate the king on L0 using a rook from L1. Escapes onto L1 must be covered too.',
        solution: '(1T1)e5(0T1)e5',
        ok: 'Checkmate across timelines! One rook checkmates on L0 while the other guards L1.',
      },
    ],
  },
  {
    id: 'stalemate', title: 'Stalemate or checkmate?', blurb: 'When no legal turn is a draw, and when it’s a loss.', category: 'fundamentals',
    recap: [
      'No legal turn and not in check: stalemate, a draw.',
      'No legal turn while in check: checkmate. Remember a turn must play every board in the present.',
      'On this site (the tournament rule), a stalemated side whose kings are all on inactive timelines loses. Why: nobody plays inactive boards, so those kings are safe from checkmate, and a draw by stalemate would be a free escape.',
    ],
    steps: [
      {
        type: 'choose', at: [TRICKY],
        say: 'If Black ends up with no legal turn but is **not** in check, who wins?',
        options: ['White', 'Nobody: it’s a draw (stalemate)'], answer: 1,
        ok: 'Stalemate is a draw. But in 5D, “no legal turn” has a twist: let’s see.',
      },
      {
        type: 'play', goal: goals.mate(), submit: 'self',
        say: 'Checkmate in one. Black must play **both** timelines, and its only piece on L+0 is a pawn. Use your bishop and a pawn.',
        solution: '(-1T1)b1e4 (0T1)a1a3',
        ok: 'The pawn blocks Black’s only piece on L+0, and Be4 attacks the king’s past self. Black can’t answer both: checkmate!',
      },
      {
        type: 'choose', at: [TRICKY],
        say: 'A stalemate, but all of Black’s kings are on **inactive** timelines. What is the result on this site?',
        options: ['A draw', 'Black loses: its kings are exiled'], answer: 1,
        ok: 'The community tournament rule: exiled kings lose a stalemate. Why: nobody has to play inactive boards, so a king hidden there can’t be checkmated, and a side that exiles its kings could almost never lose; stalemate would be its free escape. If both or neither side is exiled, it’s a draw.',
      },
    ],
  },

  // ------------------------------------------------------------------ tactics
  {
    id: 'selfcapture', title: 'Self recapture', blurb: 'A piece captured in the past can take back from the future.', category: 'tactics',
    recap: [
      'Capture a piece in the past, and its future self may capture back: a self recapture.',
      'Timing decides it. Travel a distance its future self can’t match, and it can’t reach back.',
    ],
    steps: [
      {
        type: 'play', at: [SELF_RECAPTURE],
        say: 'Your knight can travel back and take the black bishop on **e3** of turn 1, with check. Try it.',
        mark: { arrows: ['(0T2)e1>(0T1)e3'] },
        solution: '(0T2)e1(0T1)e3', reply: '(0T2)e3(1T1)e3',
        wrong: 'Your knight on e1 goes one turn back and two ranks up.',
        ok: 'The bishop’s **future self** on L0 took back: one turn back, one timeline down. A **self recapture**.',
      },
      {
        type: 'choose', at: [SELF_RECAPTURE],
        say: 'What if your knight travelled **two** turns back instead of one?',
        options: ['The bishop could still take back', 'The bishop could not: two turns and one timeline isn’t a bishop move'], answer: 1,
        ok: 'Right. Let’s set it up: first move the knight.',
      },
      {
        type: 'play', say: 'Check from **d3**.',
        solution: '(0T2)e1d3', reply: '(0T2)e5e4',
        wrong: 'Your knight on e1 jumps to d3.',
        ok: 'The king stepped to e4.',
      },
      {
        type: 'play', goal: goals.mate(), say: 'Now take the bishop on e3 of turn 1: two turns back. Checkmate in one.',
        solution: '(0T3)d3(0T1)e3',
        ok: 'Checkmate. The bishop’s future self can’t reach back: timing made the capture safe.',
      },
    ],
  },
  {
    id: 'stallcheck', title: 'Stall checks', blurb: 'Checks that make the boards a tactic needs.', category: 'tactics',
    recap: [
      'Some tactics need boards that don’t exist yet: a travel needs a past to land in.',
      'Checks force replies and add boards, even at the cost of a piece. Then the travel works.',
    ],
    steps: [
      {
        type: 'read', at: [STALL_CHECK],
        say: 'Turn 1: there is no past yet. Your bishop on d7 could check the king **through time**, if there were boards two turns back.',
        mark: { squares: ['(0T1w)d7', '(0T1w)f7'] },
      },
      {
        type: 'play', say: 'Make those boards with a check, even at the cost of a knight: **Nxf5+**.',
        solution: '(0T1)e3f5', reply: '(0T1)g6f5',
        // Either knight: the other one mates next.
        also: { '(0T1)g3f5': '(0T1)g6f5' },
        wrong: 'A knight takes on f5.',
        ok: 'Black had to take. The game now has a past.',
      },
      {
        type: 'play', goal: goals.mate(), say: 'Checkmate in one: the other knight checks, and your bishop guards the king’s escape into the past.',
        solution: '(0T2)g3f5', alts: ['(0T2)e3f5'],
        ok: 'Checkmate! Your bishop also checks the king’s self of turn 1, two turns back: that needed the board the sacrifice made.',
      },
    ],
  },
  {
    id: 'door', title: 'Closing the door', blurb: 'Block the attack on your piece, not its path.', category: 'tactics',
    recap: [
      'A piece set up for a travel often gets attacked before the travel works.',
      'Close the door: block that attack with another piece, without blocking the travel’s path.',
    ],
    steps: [
      {
        type: 'play', at: [T0, DOOR],
        say: 'Check with your queen from **a4**.',
        solution: '(0T4)d1a4', reply: '(0T4)f5d7',
        wrong: 'Your queen on d1 goes to a4.',
        ok: 'Black blocked with its bishop, which now attacks your queen.',
      },
      {
        type: 'choose', say: 'Your queen could check the king’s past self on e8 through time. But Bd7 attacks it. What now?',
        mark: { threats: ['(0T5w)d7>(0T5w)a4'] },
        options: ['Move the queen away', 'Put a piece between the bishop and your queen'], answer: 1,
        ok: 'A piece in between shuts that line, so the queen stays where it is, safe. That’s **closing the door**.',
      },
      {
        type: 'play', goal: goals.mate(), say: 'Close the door with your bishop. Checkmate in one.',
        solution: '(0T5)f1b5',
        ok: 'Checkmate: Bb5 shuts the line between the bishop and your queen, and the queen checks the king four turns back, its path still open.',
      },
    ],
  },
  {
    id: 'phasing', title: 'Phasing', blurb: 'Travel through a square a pawn just left.', category: 'tactics',
    recap: [
      'A bishop or queen travelling back in time crosses earlier boards, square by square.',
      'When a pawn moves off that path, it opens for one turn: the piece seems to phase through it.',
      'Sometimes you make the gap yourself: move the pawn off the path, then wait until the path is long enough.',
    ],
    steps: [
      {
        type: 'read', at: [PHASING, PHASING_OPEN],
        say: 'Your bishop on c2 could check the king’s past self on d6 by moving up the board and back in time at once.',
        mark: { squares: ['(0T3w)c2', '(0T1w)d6'] },
      },
      {
        type: 'choose', say: 'Its path crosses d4 and d5 on earlier boards. Your pawn just left d4. Does that matter?',
        options: ['No: pawns always block travels', 'Yes: it opened the path, for a turn'], answer: 1,
        ok: 'The window is open only now. Next turn, the path runs through boards where the pawn still blocks.',
      },
      {
        type: 'play', goal: goals.mate(), say: 'Phase through: checkmate in one.',
        solution: '(0T3)c2d3',
        ok: 'Checkmate, through the gap the pawn left. That’s **phasing**.',
      },
      {
        type: 'read', at: [PHASING_WAIT, PHASING_WAIT_START],
        say: 'Now make the gap yourself. Your dragons box in your bishop, but up the f-file and back in time it could reach the king’s past self on **f5**.',
        mark: { squares: ['(0T2w)f1', '(0T1w)f5'] },
      },
      {
        type: 'play', say: 'Your own pawn on f2 blocks that path. Move it off: push it **two** squares.',
        solution: '(0T2)f2f4', reply: '(0T2)c6c4',
        why: { '(0T2)f2f3': 'On f3 it still blocks: the path crosses f3 on turn 3. Jump past it.' },
        wrong: 'Push the f-pawn two squares, to f4.',
        ok: 'The path is clear. But f5 is four ranks up, so the bishop must go four turns back, from turn 5.',
      },
      {
        // Any move that stays on the board will do (Los Bro): a king step, or f5 with check.
        type: 'play', say: 'It’s only turn 3. **Wait**: make any move on this board.',
        goal: ({ moves: [m] }) => (m.to[0] === 0 && m.to[1] === 3)
          || 'Don’t travel: stay on this board, so that the timeline gets one turn longer.',
        solution: '(0T3)c2c3', reply: '(0T3)b6b5', also: { '(0T3)f4f5': '(0T3)e6e7' },
        ok: 'One more turn. Which piece you moved doesn’t matter: you only needed another board.',
      },
      {
        type: 'play', goal: goals.mate(), say: 'Turn 4: wait once more. Any move on this board checkmates. Can you see why?',
        solution: '(0T4)c3c2', alts: ['c2c3', 'd2c2', 'b2c2', 'd1c2', 'c1c2', 'b1c2'].map((m) => `(0T4)${m}`),
        ok: 'Checkmate: from turn 5 the bishop checks f5 of turn 1, through squares your pawn had already left. Phasing by waiting.',
      },
    ],
  },
  {
    id: 'tchaikovsky', title: 'Tchaikovsky', blurb: 'Check where the king is about to go.', category: 'tactics',
    recap: [
      'A Tchaikovsky travels to the turn before a king moved, beside the square it moved to, so it checks across timelines and the king can’t take it.',
      'It often comes after castling, or after you force the king to move.',
    ],
    steps: [
      {
        type: 'play', at: [TCHAIKOVSKY, TCHAIKOVSKY_CASTLED], goal: goals.mate(),
        say: 'Black castled on turn 1. Your bishop can travel to **g7** of turn 1, next to where the king went. Checkmate in one.',
        mark: { squares: ['(0T2b)g8'] },
        solution: '(0T3)g5(0T1)g7',
        ok: 'A **Tchaikovsky**. Castling is risky in 5D: guard the pawns first, or fianchetto.',
      },
      {
        type: 'play', at: [TCHAIKOVSKY_FORCED],
        say: 'No castling here? Force the king to move. Take on **e5** with your bishop, with check.',
        solution: '(0T1)b2e5', reply: '(0T1)e6e5',
        wrong: 'Your bishop on b2 takes on e5.',
        ok: 'The king took, and now stands on e5.',
      },
      {
        type: 'play', goal: goals.mate(), say: 'Now send your knight back to turn 1, before the king moved, where it attacks the king’s new square. Checkmate in one.',
        solution: '(0T2)e1(0T1)e3',
        ok: 'Checkmate! From the new timeline the knight checks the king on e5 across timelines, where the king can’t take it.',
      },
      {
        type: 'play', at: [TCHAIKOVSKY_MATE2], say: 'Your turn, no hints on the board. Checkmate in two: first force the king to move.',
        solution: '(0T1)f4d6', reply: '(0T1)d7d6',
        wrong: 'Look for a check that the king has to answer by capturing.',
        ok: 'The king took on d6.',
      },
      {
        type: 'play', goal: goals.mate(), say: 'Finish it.',
        solution: '(0T2)d4(0T1)e5',
        ok: 'A Tchaikovsky with your queen.',
      },
    ],
  },
  {
    id: 'tchaikovsky2', title: 'Auto and double Tchaikovsky', blurb: 'Sacrifice to pull the king in, then travel.', category: 'tactics',
    recap: [
      'Auto Tchaikovsky: sacrifice a piece to pull the king out, then travel back to where that same piece checks it.',
      'As long as the sacrifice isn’t taken back, the travel can wait: any turn that still reaches the board works.',
    ],
    steps: [
      {
        type: 'play', at: [TCHAIKOVSKY_AUTO], say: 'Sacrifice your queen on **c6**, with check.',
        solution: '(0T1)c5c6', reply: '(0T1)d7c6',
        wrong: 'Your queen on c5 takes on c6.',
        ok: 'The king took the queen.',
      },
      {
        type: 'play', say: 'Check again from **a4**, with the bishop.',
        solution: '(0T2)c2a4', reply: '(0T2)c6d6',
        wrong: 'Your bishop on c2 goes to a4.',
        ok: 'The king stepped to d6.',
      },
      {
        type: 'play', goal: goals.mate(), say: 'Send your bishop back to turn 1, taking on **a6**. On the timeline that makes, your queen is still alive. Checkmate in one.',
        solution: '(0T3)a4(0T1)a6',
        ok: 'An **auto Tchaikovsky**: on the new timeline the queen you sacrificed checks the king across timelines.',
      },
      {
        type: 'play', at: [TCHAIKOVSKY_DOUBLE], say: 'Checkmate in three, no hints: pull the king out twice.',
        solution: '(0T1)e3e6', reply: '(0T1)d7e6',
        wrong: 'Start with a sacrifice that gives check.',
        ok: 'The king took.',
      },
      {
        type: 'play', say: 'Again.',
        solution: '(0T2)c3e5', reply: '(0T2)e6e5',
        wrong: 'Another check that the king must take.',
        ok: 'The king took again.',
      },
      {
        type: 'play', goal: goals.mate(), say: 'Finish it with the common king.',
        solution: '(0T3)f3(0T2)f4',
        ok: 'A **double Tchaikovsky**.',
      },
    ],
  },
  {
    id: 'smothered', title: '5D smothered checkmate', blurb: 'A king boxed in through every dimension.', category: 'tactics',
    recap: [
      'A smothered checkmate in 5D: the king’s own pieces block it in every dimension, and a knight checks.',
      'A knight two turns back works best: one turn back, the king can often escape into the future.',
    ],
    steps: [
      {
        type: 'choose', at: [SMOTHERED],
        say: 'Black’s king on f6 is surrounded by its own pieces. Can it escape through time or across timelines?',
        mark: { squares: ['(0T2w)f6'] },
        options: ['Yes, into the past', 'No: its own pieces block it in every dimension'], answer: 1,
        ok: 'Fully blocked by its own pieces: a knight check that nothing can capture will be checkmate.',
      },
      {
        type: 'play', goal: goals.mate(), say: 'Checkmate in one with your knight.',
        solution: '(0T2)d3(0T1)d5',
        ok: 'Checkmate: smothered in all four dimensions.',
      },
    ],
  },
  {
    id: 'timetrap', title: 'Time trap', blurb: 'Freeze a timeline with a check.', category: 'tactics',
    recap: [
      'With several timelines, a check on one freezes it: the defender has to answer there.',
      'Use the turn you gain on another timeline, where the defence can’t be set up in time.',
    ],
    steps: [
      {
        type: 'play', at: [TIME_TRAP], say: 'Two timelines. Check with your knight on −0 (**Nb4**), and take on **d5** with your queen on +0.',
        solution: '(-1T1)d3b4 (0T1)d3d5', reply: '(0T1)d6c4 (-1T1)a5b4',
        wrong: 'The knight on d3 of −0 goes to b4; the queen on d3 of +0 takes on d5.',
        ok: 'Black had to spend its −0 move on the check, and couldn’t defend anything else.',
      },
      {
        type: 'play', goal: goals.mate(), say: 'Now travel with your queen to the timeline Black couldn’t defend. Checkmate in one.',
        solution: '(0T2)d5(-1T1)d6',
        ok: 'Checkmate. The check on −0 trapped that timeline, so its defence never came.',
      },
      {
        type: 'play', at: [TIME_TRAP_QUEEN], say: 'Another one: win the black queen. Trap −0 with a check, and bring your knight to **e2** on +0.',
        solution: '(-1T1)a3c5 (0T1)c1e2', reply: '(0T1)b6c6 (-1T1)d6c5',
        wrong: 'Your bishop takes on c5 on −0, with check; the knight on c1 of +0 goes to e2.',
        ok: 'The king took your bishop. Now the queen.',
      },
      {
        type: 'play', say: 'Your knight can now take the queen on −0, travelling across timelines.',
        solution: '(0T2)e2(-1T2)e4',
        wrong: 'Your knight on e2 of +0 jumps to e4 on −0.',
        ok: 'The queen is gone, with check.',
      },
    ],
  },
  {
    id: 'multicheck', title: 'Multitimeline checks', blurb: 'Checks along lines through many timelines.', category: 'tactics',
    recap: [
      'A line can run through many timelines at once: a bishop moves along two dimensions, a queen along up to four.',
      'Look from the king along every dimension, not just its board: a check can come from timelines, turns and ranks away, through empty squares.',
    ],
    steps: [
      {
        type: 'play', at: [MULTI_DIAGONAL], goal: goals.mate(),
        say: 'Checkmate in one. Line your bishop up with the king, through the timelines.',
        mark: { squares: ['(2T1w)d2', '(-1T2w)c6'] },
        solution: '(2T1)d2c3',
        wrong: 'Your bishop on d2 of L2 steps to c3. Then c4 on L1, c5 on L0 and c6 on L−1 make one long diagonal.',
        ok: 'A **long diagonal**: c3, then c4 on L1, c5 on L0 and the king on c6 of L−1. A bishop moves equally in timeline and rank.',
      },
      {
        type: 'play', at: [MULTI_TRIAGONAL], goal: goals.mate(),
        say: 'Checkmate in one. A queen can move in three dimensions at once.',
        mark: { squares: ['(2T1w)c1', '(-1T2w)d6'] },
        solution: '(2T1)c1a3',
        wrong: 'Your queen on c1 of L2 goes to a3. Then b4 on L1, c5 on L0 and d6 on L−1 make one line to the king.',
        ok: 'A **triagonal**: three timelines, files and ranks, through the empty b4 on L1 and c5 on L0. Black must move on L1 and L2 first.',
      },
      {
        type: 'play', at: [MULTI_QUADRAGONAL], goal: goals.mate(),
        say: 'Checkmate in one. This time the queen uses all **four** dimensions.',
        mark: { squares: ['(2T1w)c1', '(-1T5w)d6'] },
        solution: '(2T1)c1a3',
        wrong: 'Your queen on c1 of L2 goes to a3. From there b4 (L1, turn 3), c5 (L0, turn 4) and d6 (L−1, turn 5) lead to the king.',
        ok: 'A **quadragonal**: three turns, three timelines, three files and three ranks, through b4 on L1 and c5 on L0.',
      },
    ],
  },
  {
    id: 'jurassic', title: 'The Jurassic rook', blurb: 'Send a rook as far into the past as it helps.', category: 'tactics',
    recap: [
      'A Jurassic is a rook or queen travelling far into the past, often to the first turns.',
      'Attacking: check first, then travel, so your opponent can’t travel before you. Capturing on arrival is even better.',
      'Defending: the farther you go, the more time you gain. But check the board you land on: it has to be good for you.',
    ],
    steps: [
      {
        type: 'choose', at: [JURASSIC_FIRST, JURASSIC_FIRST_LINE],
        say: 'Your rook on e2 can go back to e2 of any earlier turn. Which trip do you think is best?',
        mark: { squares: ['(0T6w)e2'], boards: ['(0T5w)', '(0T1w)'] },
        options: ['A short one: back to turn 5', 'A long one: back to turn 1'], answer: 1,
        ok: 'You leave your king alone on L0. The farther back you land, the longer L0 has to wait.',
      },
      {
        type: 'play', say: 'Travel to **turn 1** with your rook.',
        solution: '(0T6)e2(0T1)e2',
        why: Object.fromEntries([2, 3, 4, 5].map((t) => [`(0T6)e2(0T${t})e2`, 'Too near: the present is soon back on L0, where your king would be alone against a rook. Go farther.'])),
        wrong: 'Your rook on e2 goes five turns back, to e2 of turn 1.',
        ok: 'Check, and two rooks against one on L1, with five turns to use them. That’s a **Jurassic rook**.',
      },
      {
        type: 'play', at: [JURASSIC_SAFE, JURASSIC_SAFE_LINE],
        say: 'Look before you land. Black threatens checkmate, and your rook on e1 has only **one** good board to travel to. Find it.',
        mark: { squares: ['(0T4w)e1'] },
        solution: '(0T4)e1(0T0)e1', reply: '(1T0)e4f4',
        why: Object.fromEntries([1, 2, 3].map((t) => [`(0T4)e1(0T${t})e1`, 'The black pieces are all there too: Black checkmates in one on that board. Which board has fewer?'])),
        wrong: 'On which board is Black’s king alone?',
        ok: 'On turn 0 Black’s king is alone against your queen and rook. It had to step out of check.',
      },
      {
        type: 'play', goal: goals.mate(), say: 'Checkmate in one, on the timeline you made.',
        solution: '(1T1)c5e5',
        wrong: 'Bring your queen next to the king, where your rook protects it.',
        ok: 'Checkmate. How far you travel matters, and so does the board you land on.',
      },
      {
        type: 'choose', at: [JURASSIC_DUEL, JURASSIC_DUEL_LINE],
        say: 'From e5, your rook could travel to turn 1 and take a rook. But Black’s rook on a4 can travel too. What first?',
        mark: { squares: ['(0T6w)e5', '(0T1w)e5', '(0T6w)a4'] },
        options: ['Rook to e5 at once', 'A check'], answer: 1,
        ok: 'After Re5, Black would check you and travel first. When **you** check, Black has no time for that.',
      },
      {
        type: 'play', say: 'Check the king by taking a pawn.',
        solution: '(0T6)e1e6', reply: '(0T6)b6c5',
        why: { '(0T6)e1e5': 'No check: Black plays Rc4+ and travels first.' },
        wrong: 'Your rook on e1 goes up the e-file and takes on e6.',
        ok: 'The king had to move.',
      },
      {
        type: 'play', say: 'Now reach the square you want to travel from, with another check.',
        solution: '(0T7)e6e5', reply: '(0T7)c5d4',
        wrong: 'Your rook on e6 steps down to e5.',
        ok: 'The king attacks your rook. But it’s your turn, and the way back in time is open.',
      },
      {
        type: 'play', say: 'Travel, and take a rook in the past.',
        solution: '(0T8)e5(0T1)e5',
        why: { '(0T8)e5(0T2)e5': 'One turn further: on turn 1 a black rook still stood on e5.' },
        wrong: 'Black’s rook stood on e5 on turn 1.',
        ok: 'A rook won, and seven turns before L0 matters again. **Check first, then travel**: Kairos sees a forced checkmate from here.',
      },
      {
        type: 'play', at: [JURASSIC_LATE, JURASSIC_LATE_LINE],
        say: 'Now defend. On L−1, Black’s bishop and pawn will soon help checkmate you. Buy as much time as you can with your rook on f5.',
        mark: { squares: ['(0T7w)f5', '(-1T7w)a2', '(-1T7w)b1'] },
        goal: ({ moves: [m] }) => (m.from[2] === 5 && m.to[1] <= 2)
          || (m.to[1] < m.from[1] ? 'That buys too little time: go farther back.' : 'Black still checkmates you in a few turns. Only a travel puts that off.'),
        solution: '(0T7)f5(0T1)f5',
        wrong: 'The farther back your rook lands, the longer the checkmate has to wait.',
        ok: 'The checkmate on L0 has to wait, and you have two rooks on L1. You were lost; now the game is about even.',
      },
    ],
  },
  {
    id: 'jurassic2', title: 'Stopping a Jurassic', blurb: 'Check first, or prepare a trip of your own.', category: 'tactics', flip: true,
    recap: [
      'A king in check can’t wait: check your opponent on the turn before they travel.',
      'If the checking piece can travel too, you get the Jurassic instead.',
      'No check? Prepare a counter-Jurassic: if they travel, you travel too. It doesn’t always save you.',
    ],
    steps: [
      {
        type: 'choose', at: [JURASSIC_DUEL, `${JURASSIC_DUEL_LINE} (0T6)e1e5 submit`],
        say: 'You play Black. White’s rook on e5 is about to travel to turn 1 and take your rook there. How do you stop it?',
        mark: { squares: ['(0T6b)e5'], boards: ['(0T1b)'] },
        options: ['Move your rook on turn 1 away', 'Check White’s king now'], answer: 1,
        ok: 'Turn 1 is already played. But a check has to be answered at once, so White can’t travel.',
      },
      {
        type: 'play', say: 'Check White’s king with your rook.',
        solution: '(0T6)a4c4', reply: '(0T7)c1b2',
        wrong: 'Your rook on a4 goes to the king’s file.',
        ok: 'White’s king had to move. Now it’s your turn, and your rook can travel too.',
      },
      {
        type: 'play', say: 'Play your own Jurassic: travel with check, far enough back to win.',
        goal: ({ moves: [m] }) => (m.from[2] === 2 && m.from[3] === 3 && m.to[1] <= 2)
          || (m.to[1] < m.from[1] ? 'Too near: White’s attack on L0 is back too soon. Go farther.' : 'White’s rook is still ready to travel. Go first!'),
        solution: '(0T7)c4(0T1)c4',
        wrong: 'Your rook on c4 goes back to one of the first turns.',
        ok: 'Check, and now White has no time to travel. You turned the threat around: Kairos sees a forced checkmate.',
      },
      {
        type: 'play', at: [JURASSIC_DUEL, `${JURASSIC_DUEL_LINE} (0T6)e1e5 submit`],
        say: 'Suppose you had no check. White will travel next turn: put your rook where it can travel back too, and win a rook.',
        mark: { boards: ['(0T1b)'] },
        solution: '(0T6)a4a3',
        why: { '(0T6)a4c4': 'That’s the check again, and it is stronger. But try the other idea: where did White’s rook go on turn 1?' },
        wrong: 'On turn 1, White’s rook went to a3. Put your rook on that square.',
        ok: 'A **counter-Jurassic**: if White travels, so can you, taking that rook. It’s no cure-all: here White stays a little better.',
      },
    ],
  },

  // ------------------------------------------------------------------ the f7 sac
  {
    id: 'f7sac', title: 'The f7 sac', blurb: 'A queen in the past, on Black’s weakest square.', category: 'f7',
    recap: [
      'On turn 1 nothing but the king guards f7. A queen or bishop that travels there gives check.',
      'The king must take, and the game goes back to turn 1 on a new timeline, with every Black piece still at home.',
      'You then attack on that timeline alone until the present catches up: knight h3 and g5, then the queen.',
    ],
    steps: [
      {
        type: 'read', at: [T0, F7_SETUP],
        say: 'A common opening trap: the **f7 sac**. Watch your queen on b3: through time, it can reach **f7**.',
        mark: { squares: ['(0T5w)b3'] },
      },
      {
        type: 'choose',
        say: 'Your queen can travel back to f7 of **turn 1**, four turns ago. What guards f7 on that board?',
        mark: { arrows: ['(0T5)b3>(0T1)f7'], squares: ['(0T1w)f7'] },
        options: ['Only the king', 'The king and a knight', 'Nothing at all'], answer: 0,
        ok: 'On turn 1 Black hasn’t moved a piece yet. Undeveloped boards are where the f7 sac strikes.',
      },
      {
        type: 'play', say: 'Capture on **f7** of turn 1 with your queen.',
        mark: { arrows: ['(0T5)b3>(0T1)f7'] },
        solution: '(0T5)b3(0T1)f7', reply: '(1T1)e8f7',
        wrong: 'Your queen on b3 goes four turns back, to f7 on turn 1.',
        ok: 'Check, so the king had to take. A new timeline, L1, starts on turn 1 with Black’s king pulled out.',
      },
      {
        type: 'choose',
        say: 'The present is on **turn 2**, on L1. Must you also play your L0 board on turn 5?',
        mark: { boards: ['(1T2w)'] },
        options: ['Yes, every turn', 'No: it is ahead of the present'], answer: 1,
        ok: 'L0 waits until the present catches up. Until then every move is on L1, against an exposed king.',
      },
      {
        type: 'play', say: 'Knight to **h3**, heading for g5. (Not f3: your queen needs f3 and h5 free.)',
        solution: '(1T2)g1h3', reply: '(1T2)g8f6',
        wrong: 'The knight on g1 of L1 goes to h3.',
        ok: 'Black brought a knight out. Now check.',
      },
      {
        type: 'play', say: 'Check from **g5**.',
        solution: '(1T3)h3g5', reply: '(1T3)f7e8',
        wrong: 'Your knight on h3 jumps to g5, attacking f7 and the king.',
        ok: 'The king ran back to e8.',
      },
      {
        type: 'play', say: 'Push **c3**: it frees c2, the path of your queen from d1 to b3.',
        solution: '(1T4)c2c3', reply: '(1T4)d7d5',
        wrong: 'Push the c2 pawn of L1 one square.',
        ok: 'One more move.',
      },
      {
        type: 'play', say: 'Queen to **b3**, with check.',
        solution: '(1T5)d1b3',
        wrong: 'Your queen on d1 of L1 goes to b3.',
        ok: 'Checkmate on L1: the king has no square left there. Black’s only hope is a move through time, as the softmate lesson shows.',
      },
    ],
  },
  {
    id: 'f7sac2', title: 'The f7 sac: a second pattern', blurb: 'Knight h3, queen f3, knight f4.', category: 'f7',
    recap: [
      'After the f7 sac, the knight goes to h3, not f3, to leave the queen f3 and h5.',
      'If Black opens the e-pawn first, check on the diagonal at once: queen f3, then knight f4.',
    ],
    steps: [
      {
        type: 'read', at: [T0, F7_TAKEN],
        say: 'The same sac, the king back on f7 of L1. This time Black will push **e6** early. Watch the diagonal to the king.',
        mark: { squares: ['(1T2w)f7'] },
      },
      {
        type: 'play', say: 'Knight to **h3** again.',
        solution: '(1T2)g1h3', reply: '(1T2)e7e6',
        wrong: 'The knight on g1 of L1 goes to h3.',
        ok: 'Black pushed e6.',
      },
      {
        type: 'play', say: 'Push your **e** pawn one square, so your queen can reach f3.',
        solution: '(1T3)e2e3', reply: '(1T3)g7g6',
        wrong: 'The pawn on e2 of L1 goes to e3.',
        ok: 'Now the diagonal.',
      },
      {
        type: 'play', say: 'Check from **f3**, straight at the king on f7.',
        solution: '(1T4)d1f3', reply: '(1T4)d8f6',
        wrong: 'Your queen on d1 of L1 goes to f3.',
        ok: 'Black blocked with its queen.',
      },
      {
        type: 'play', say: 'Knight to **f4**, with check.',
        solution: '(1T5)h3f4',
        wrong: 'Your knight on h3 goes to f4.',
        ok: 'Checkmate on L1 again. Black’s only hope is a move through time, as the softmate lesson shows.',
      },
    ],
  },
  {
    id: 'f7bishop', title: 'The bishop’s f7 sac', blurb: 'A bishop phases up the f-file and back in time.', category: 'f7',
    recap: [
      'A bishop can make the f7 sac too, going up the f-file and back in time at once.',
      'Its path needs empty squares on your boards: here the f-pawn and the knight reached them only after it passed. That’s phasing.',
      'The new timeline starts before the queen trade, and L0 is far ahead in time: no parallel defence can reach. Kairos rates the sac about +3.',
    ],
    steps: [
      {
        type: 'read', at: [T0, F7_BISHOP],
        say: 'The queens are traded, but the f7 sac is still on. This time with your **bishop** on f1: up the f-file and back in time, to f7 of turn 1.',
        mark: { arrows: ['(0T7)f1>(0T1)f7'] },
      },
      {
        type: 'choose',
        say: 'Its path crosses f4 on turn 4 and f3 on turn 5. Your pawn and knight stand there now. Do they block it?',
        mark: { squares: ['(0T4w)f4', '(0T5w)f3'] },
        options: ['Yes: they are on the f-file', 'No: they arrived just after, on Black’s board of those turns'], answer: 1,
        ok: 'On your boards of turns 4 and 5 those squares were still empty. The bishop **phases** through them.',
      },
      {
        type: 'play', say: 'Sac on **f7** of turn 1 with your bishop, with check.',
        mark: { arrows: ['(0T7)f1>(0T1)f7'] },
        solution: '(0T7)f1(0T1)f7', reply: '(1T1)e8f7',
        wrong: 'Your bishop on f1 goes six turns back and six squares up, to f7.',
        ok: 'The king took. On L1 both queens are back: that timeline starts before the trade.',
      },
      {
        type: 'choose',
        say: 'Could Black defend L1 in parallel, with a piece from L0?',
        mark: { boards: ['(0T7b)'] },
        options: ['Yes, the bishop on d6', 'No: L0 is on turn 7, too far ahead'], answer: 1,
        ok: 'No black piece on L0 can reach L1 at all. Black must defend on L1 alone.',
      },
      {
        type: 'play', say: 'The same attack as with the queen: knight to **h3**, heading for g5.',
        solution: '(1T2)g1h3', reply: '(1T2)g8f6',
        wrong: 'The knight on g1 of L1 goes to h3.',
        ok: 'Black brought a knight out.',
      },
      {
        type: 'play', say: 'Check from **g5**.',
        solution: '(1T3)h3g5', reply: '(1T3)f7e8',
        wrong: 'Your knight on h3 jumps to g5.',
        ok: 'The king went back to e8.',
      },
      {
        type: 'play', say: 'Push **c3**, opening the way for your queen to b3.',
        solution: '(1T4)c2c3',
        wrong: 'Push the c2 pawn of L1 one square.',
        ok: 'Qb3 is coming, as in the queen sac. Black’s best defence is a travel into the past: the softmate of the next lesson.',
      },
    ],
  },
  {
    id: 'softmate', title: 'Softmate: an example', blurb: 'A checkmate that time can delay, and one way to finish it.', category: 'f7',
    recap: [
      'A softmate is checkmate on one board that the defender delays by travelling: the present goes back, and the checkmated board waits.',
      'Each escape makes a new timeline, often another undeveloped board. Sac on f7 again there.',
      'This was one line: Black has other escapes, and each needs its own answer. The idea stays the same.',
      'Kairos rates the f7 sac about +3 for White, and the first pattern’s softmate is checkmate in 3.',
    ],
    steps: [
      {
        type: 'read', at: [T0, F7_SOFTMATE], then: '(0T5)f6(0T3)f5',
        say: 'The first pattern’s checkmate. But Black’s knight on L0 jumped two turns back, making timeline **L−1**.',
        mark: { boards: ['(-1T4w)'] },
      },
      {
        type: 'choose', say: 'The present is back on **turn 4**. Must Black answer the check on L1 now?',
        mark: { boards: ['(1T5b)'] },
        options: ['Yes, at once', 'No: L1 is ahead of the present, so it waits'], answer: 1,
        ok: 'Checkmate on a board that a travel can delay is a **softmate**. It isn’t over: the travel gave you a new board.',
      },
      {
        type: 'play', say: 'L−1 is another early board, with your queen on b3 and f7 guarded only by the king. Sac on **f7** again!',
        solution: '(-1T4)b3f7', reply: '(-1T4)e8f7',
        wrong: 'Your queen on b3 of L−1 takes on f7, on the same board.',
        ok: 'The king took again.',
      },
      {
        type: 'play', say: 'Check with your bishop from **c4**.',
        solution: '(-1T5)f1c4', reply: '(-1T5)f7(0T4)g7',
        wrong: 'Your bishop on f1 of L−1 goes to c4.',
        ok: 'The king fled into the past: to g7 of L0, turn 4, making another timeline.',
      },
      {
        type: 'play', goal: goals.mate(), say: 'Find the checkmate on the timeline the king just made.',
        mark: { boards: ['(-2T5w)'] },
        solution: '(-2T5)b5d7',
        ok: 'Checkmate, by the bishop from b5! Softmates are won like this: every escape into the past makes a board you can attack again.',
      },
    ],
  },
  {
    id: 'f7defence', title: 'Stopping the f7 sac', blurb: 'Three kinds of defence: block, defend in parallel, or strike back.', category: 'f7', flip: true,
    recap: [
      'There are three kinds of defence. These lines are one example of each: every kind has many setups.',
      'Block the path: a pawn (or a piece) on the queen’s route back in time stops the sac before it starts.',
      'Parallel defence: bring a piece from another timeline to guard the mating square.',
      'Counter-travel: let White attack, and checkmate first through time. The Danrelle is the classic one.',
    ],
    steps: [
      {
        type: 'read', at: [T0, F7_BLOCKED],
        say: 'You play Black now. There are **three** kinds of defence against the f7 sac: block the path, defend in parallel, or strike back first. One example of each.',
      },
      {
        type: 'read',
        say: 'Here White’s queen on b3 eyes f7. But your pawn went to **d5** on turn 2.',
        mark: { squares: ['(0T3w)d5'], arrows: ['(0T5)b3>(0T1)f7'] },
      },
      {
        type: 'choose', say: 'The queen’s path back to f7 of turn 1 crosses d5 on turn 3. Can it still get there?',
        mark: { squares: ['(0T3w)d5'] },
        options: ['Yes, it jumps over', 'No: d5 blocks the path'], answer: 1,
        ok: 'Defence one: **block the path**. Most opening theory is about this: keep a pawn or piece on the route back.',
      },
      {
        type: 'play', at: [T0, F7_PARALLEL],
        say: 'White sacked on f7 and threatens **Qb3**, mating your king on L1. Bring your L0 queen to **b5** on L1, guarding b3.',
        mark: { squares: ['(1T4b)b3'] },
        solution: '(0T5)b6(1T4)b5',
        wrong: 'Your queen on b6 of L0 goes one turn back and one timeline down, to b5.',
        ok: 'Defence two: a **parallel defence**. A piece from another timeline guards the mating square.',
      },
      {
        type: 'play', at: [T0, F7_DANRELLE], check: true, goal: goals.mate(),
        say: 'White’s queen checks you from f3. Don’t defend: your queen on b6 can reach **f2** of turn 1. Checkmate!',
        solution: '(0T5)b6(0T1)f2',
        ok: 'The **Danrelle**: Black let White attack, then checkmated first, through time. Risky, and it needs theory.',
      },
    ],
  },

  // ------------------------------------------------------------------ fairy pieces
  {
    id: 'fairy', title: 'Fairy pieces', blurb: 'Princess, unicorn, dragon and brawn.', piece: 'unicorn', category: 'advanced',
    recap: [
      'Princess: a queen that can’t move along three or four dimensions at once: only rook and bishop moves.',
      'Unicorn: exactly three dimensions at once, the same distance in each.',
      'Dragon: exactly four dimensions at once. Neither can move on a single board.',
      'Brawn: a pawn that also captures one step along any two dimensions, as long as its steps in rank and timeline are forward (at least one of them).',
    ],
    steps: [
      {
        type: 'play', at: [FAIRY_PRINCESS],
        say: 'Some variants add fairy pieces. A **princess** is a queen that can’t move along three or four dimensions at once. Capture the knight: one turn back, one file right.',
        solution: '(0T3)c3(0T2)d3',
        wrong: 'One turn back, one file right: a bishop-like move.',
        ok: 'A queen could also go along three or four dimensions at once; a princess never can.',
      },
      {
        type: 'play', at: [FAIRY_UNICORN],
        say: 'A **unicorn** moves along exactly three dimensions. Capture: one turn back, one right, one up.',
        solution: '(0T3)c2(0T2)d3',
        wrong: 'One turn back, one file right, one rank up.',
        ok: 'Three dimensions, never fewer.',
      },
      {
        type: 'play', at: [FAIRY_DRAGON],
        say: 'A **dragon** moves along all four dimensions at once. Capture the knight on L1.',
        solution: '(0T3)c2(1T2)d3',
        wrong: 'One turn back, one timeline down, one right, one up.',
        ok: 'All four, every time.',
      },
      {
        type: 'choose', at: [FAIRY_UNICORN], say: 'Can a unicorn or a dragon move on just its own board?',
        options: ['Yes', 'No'], answer: 1,
        ok: 'A move on one board changes only file and rank: two dimensions. Both need more.',
      },
      {
        type: 'play', at: [FAIRY_BRAWN],
        say: 'A **brawn** is a pawn that captures one step along any two dimensions, if its rank and timeline steps go forward. Capture: one timeline up, one file right.',
        solution: '(0T1)c3(-1T1)d3',
        wrong: 'One timeline up, one file right.',
        ok: 'A pawn couldn’t: across timelines it captures only with a step forward and one sideways in time.',
      },
      {
        type: 'play', at: [FAIRY_BRAWN_TIME],
        say: 'Back in time is fine too, while the rank step goes forward. Capture the knight’s past self: one turn back and one rank forward.',
        solution: '(0T2)c3(0T1)c4',
        wrong: 'One turn back, one rank forward: the knight on c4 on turn 1.',
        ok: 'Back in time, forward in rank: every timeline or rank step a brawn takes is forward.',
      },
    ],
  },
  {
    id: 'fairy2', title: 'Royal pieces', blurb: 'Royal queen and common king.', piece: 'royalqueen', category: 'advanced',
    recap: [
      'Royal queen: moves like a queen, but is royal: it can be checked and checkmated like a king.',
      'Common king: moves like a king, but is not royal: it can be captured like any piece.',
    ],
    steps: [
      {
        type: 'play', at: [FAIRY_ROYAL], check: true, goal: goals.any,
        say: 'A **royal queen** moves like a queen but counts as a king. The rook attacks it: get it to safety.',
        solution: '(0T1)c3d4',
        ok: 'Royal pieces must never be left where they can be captured.',
      },
      {
        type: 'choose', at: [FAIRY_COMMON],
        say: 'A **common king** moves like a king but isn’t royal. The rook attacks it. Are you in check?',
        options: ['Yes', 'No'], answer: 1,
        ok: 'Not royal: losing it is like losing any other piece.',
      },
    ],
  },
];

// ------------------------------------------------------------------ notation

const FILES = 'abcdefgh';

/** A move's 5DUCI text: (0T3)a3(0T2)a3, or (0T1)a1a4 on one board. */
export function moveLan(m) {
  const sq = (p) => FILES[p[2]] + (p[3] + 1);
  const a = `(${m.from[0]}T${m.from[1]})${sq(m.from)}`;
  const same = m.from[0] === m.to[0] && m.from[1] === m.to[1];
  return (same ? a + sq(m.to) : `${a}(${m.to[0]}T${m.to[1]})${sq(m.to)}`) + (m.promote || '');
}

const MOVE = /\((-?\d+)T(\d+)\)([a-h])(\d)(?:\((-?\d+)T(\d+)\))?([a-h])(\d)([QRBNUDSCP]?)/g;

/** The moves of an action in 5DUCI notation (space separated). */
export function parseMoves(text) {
  const out = [];
  for (const m of (text || '').matchAll(MOVE)) {
    const [, l, t, fx, fy, tl, tt, tx, ty, p] = m;
    const mv = { from: [+l, +t, FILES.indexOf(fx), +fy - 1], to: [tl == null ? +l : +tl, tt == null ? +t : +tt, FILES.indexOf(tx), +ty - 1] };
    if (p) mv.promote = p;
    out.push(mv);
  }
  return out;
}

/** A board '(0T2w)' or square '(0T2w)a3' as {l, t, c[, x, y]}; `c` defaults to `player`. */
export function parsePlace(text, player = 0) {
  const m = /^\((-?\d+)T(\d+)([wb]?)\)(?:([a-h])(\d))?$/.exec(text.trim());
  if (!m) throw new Error(`bad place ${text}`);
  const p = { l: +m[1], t: +m[2], c: m[3] ? (m[3] === 'b' ? 1 : 0) : player };
  if (m[4]) { p.x = FILES.indexOf(m[4]); p.y = +m[5] - 1; }
  return p;
}

/** Whether square [l, t, x, y] is the square `text` names (its colour aside). */
function sameSquare(sq, text) {
  const p = parsePlace(text);
  return sq[0] === p.l && sq[1] === p.t && sq[2] === p.x && sq[3] === p.y;
}

/** A step's marks for the board (`overlay.lesson`), `player` being the side to move. */
export function marksOf(mark, player) {
  if (!mark) return null;
  const arrow = (text, c) => {
    const [a, b] = text.split('>').map((s) => parsePlace(s, c));
    return { from: [a.l, a.t, a.x, a.y], to: [b.l, b.t, b.x, b.y], c: a.c };
  };
  return {
    boards: (mark.boards || []).map((s) => parsePlace(s, player)),
    squares: (mark.squares || []).map((s) => parsePlace(s, player)),
    arrows: (mark.arrows || []).map((s) => arrow(s, player)),
    threats: (mark.threats || []).map((s) => arrow(s, 1 - player)),
    voids: (mark.voids || []).map((s) => parsePlace(s, player)),
  };
}

/** Whether a clicked square {l, t, c, x, y} is on `target` (a board, or that square). */
export function onTarget(sq, target) {
  const p = parsePlace(target, sq.c);
  if (p.l !== sq.l || p.t !== sq.t || p.c !== sq.c) return false;
  return p.x == null || (p.x === sq.x && p.y === sq.y);
}
