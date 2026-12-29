export interface OpeningTrap {
  id: string;
  name: string;
  eco: string;
  side: 'w' | 'b';
  description: string;
  movesSan: string[];
  /** 0-based ply index into `movesSan` for the decisive tactical move. */
  keyTrapPly: number;
  tip: string;
}

export const OPENING_TRAPS: readonly OpeningTrap[] = [
  {
    id: 'legals-trap',
    name: "Legal's Trap",
    eco: 'C41',
    side: 'w',
    description:
      'A classic Philidor Defense queen sacrifice where White ignores the pin on f3 to deliver a quick checkmate with the minor pieces.',
    movesSan: [
      'e4', 'e5',
      'Nf3', 'd6',
      'Bc4', 'Bg4',
      'Nc3', 'g6',
      'Nxe5', 'Bxd1',
      'Bxf7+', 'Ke7',
      'Nd5#',
    ],
    keyTrapPly: 8,
    tip: 'When Black leaves e5 undefended and pins the f3-knight without ...Nc6, 5. Nxe5 sacrifices the queen for a forced mate.',
  },
  {
    id: 'fried-liver',
    name: 'Fried Liver Attack',
    eco: 'C57',
    side: 'w',
    description:
      'In the Two Knights Defense, White sacrifices a knight on f7 to drag the Black king into the center under a fierce attack.',
    movesSan: [
      'e4', 'e5',
      'Nf3', 'Nc6',
      'Bc4', 'Nf6',
      'Ng5', 'd5',
      'exd5', 'Nxd5',
      'Nxf7', 'Kxf7',
      'Qf3+', 'Ke6',
      'Nc3',
    ],
    keyTrapPly: 10,
    tip: 'After 5...Nxd5, strike with 6. Nxf7! followed by 7. Qf3+ and 8. Nc3 to pile pressure onto the pinned d5-knight.',
  },
  {
    id: 'stafford-gambit',
    name: 'Stafford Gambit Trap',
    eco: 'C42',
    side: 'b',
    description:
      'Black gambits a pawn in the Petrov Defense and lures White into pinning the f6-knight, setting up a queen-sacrifice checkmate.',
    movesSan: [
      'e4', 'e5',
      'Nf3', 'Nf6',
      'Nxe5', 'Nc6',
      'Nxc6', 'dxc6',
      'd3', 'Bc5',
      'Bg5', 'Nxe4',
      'Bxd8', 'Bxf2+',
      'Ke2', 'Bg4#',
    ],
    keyTrapPly: 11,
    tip: 'Once White plays 6. Bg5?, unleash 6...Nxe4! — if White takes the queen on d8, 7...Bxf2+ and 8...Bg4# is mate.',
  },
  {
    id: 'englund-gambit',
    name: 'Englund Gambit Trap',
    eco: 'A40',
    side: 'b',
    description:
      'Black sacrifices the e-pawn on move 1 and uses ...Qb4+ and ...Bb4 to win material or deliver a back-rank mate.',
    movesSan: [
      'd4', 'e5',
      'dxe5', 'Nc6',
      'Nf3', 'Qe7',
      'Bf4', 'Qb4+',
      'Bd2', 'Qxb2',
      'Bc3', 'Bb4',
      'Qd2', 'Bxc3',
      'Qxc3', 'Qc1#',
    ],
    keyTrapPly: 11,
    tip: 'After 6. Bc3, pin the bishop immediately with 6...Bb4! If White defends with 7. Qd2, 7...Bxc3 8. Qxc3 leads to 8...Qc1#.',
  },
  {
    id: 'fishing-pole',
    name: 'Fishing Pole Trap',
    eco: 'C65',
    side: 'b',
    description:
      'In the Ruy Lopez Berlin Defense, Black plants a knight on g4 and baits White with ...h5 to blast open the h-file for the queen and rook.',
    movesSan: [
      'e4', 'e5',
      'Nf3', 'Nc6',
      'Bb5', 'Nf6',
      'O-O', 'Ng4',
      'h3', 'h5',
      'hxg4', 'hxg4',
      'Ne1', 'Qh4',
      'f3', 'g3',
    ],
    keyTrapPly: 9,
    tip: 'Meet 5. h3 with 5...h5! If White captures the knight, 6...hxg4 opens the h-file for ...Qh4 and a crushing ...g3 advance.',
  },
  {
    id: 'noahs-ark',
    name: "Noah's Ark Trap",
    eco: 'C77',
    side: 'b',
    description:
      'A classic Ruy Lopez trap where Black uses the queenside pawns (...a6, ...b5, ...c5, ...c4) to snare White’s Spanish bishop on b3.',
    movesSan: [
      'e4', 'e5',
      'Nf3', 'Nc6',
      'Bb5', 'a6',
      'Ba4', 'd6',
      'd4', 'b5',
      'Bb3', 'Nxd4',
      'Nxd4', 'exd4',
      'Qxd4', 'c5',
      'Qd5', 'Be6',
      'Qc6+', 'Bd7',
      'Qd5', 'c4',
    ],
    keyTrapPly: 21,
    tip: 'After 8. Qxd4? c5 9. Qd5 Be6 10. Qc6+ Bd7 11. Qd5, close the cage with 11...c4! to trap the b3-bishop.',
  },
  {
    id: 'lasker-trap',
    name: 'Lasker Trap',
    eco: 'D08',
    side: 'b',
    description:
      'From the Albin Countergambit, Black sacrifices a pawn and uses a famous knight underpromotion on g1 to seize the initiative.',
    movesSan: [
      'd4', 'd5',
      'c4', 'e5',
      'dxe5', 'd4',
      'e3', 'Bb4+',
      'Bd2', 'dxe3',
      'Bxb4', 'exf2+',
      'Ke2', 'fxg1=N+',
      'Rxg1', 'Bg4+',
    ],
    keyTrapPly: 13,
    tip: 'If White grabs on b4, play 6...exf2+ 7. Ke2 and underpromote with 7...fxg1=N+! to keep White’s king under attack and win the queen with 8...Bg4+.',
  },
  {
    id: 'elephant-trap',
    name: 'Elephant Trap',
    eco: 'D51',
    side: 'b',
    description:
      'In the Queen’s Gambit Declined, Black sets up a decoy on d5 and springs ...Bb4+ when White tries to win the central pawn.',
    movesSan: [
      'd4', 'd5',
      'c4', 'e6',
      'Nc3', 'Nf6',
      'Bg5', 'Nbd7',
      'cxd5', 'exd5',
      'Nxd5', 'Nxd5',
      'Bxd8', 'Bb4+',
      'Qd2', 'Bxd2+',
      'Kxd2', 'Kxd8',
    ],
    keyTrapPly: 11,
    tip: 'When White greedily plays 6. Nxd5?, recapture 6...Nxd5! After 7. Bxd8, 7...Bb4+ forces White to give back the queen and lose a piece.',
  },
  {
    id: 'traxler-counterattack',
    name: 'Traxler Counterattack',
    eco: 'C57',
    side: 'b',
    description:
      'Instead of defending f7 against Ng5, Black unleashes ...Bc5! sacrificing on f2 to drag White’s king into a mating net.',
    movesSan: [
      'e4', 'e5',
      'Nf3', 'Nc6',
      'Bc4', 'Nf6',
      'Ng5', 'Bc5',
      'Nxf7', 'Bxf2+',
      'Kxf2', 'Nxe4+',
      'Kg1', 'Qh4',
    ],
    keyTrapPly: 9,
    tip: 'After 5. Nxf7? ignore the queen and rook with 5...Bxf2+! 6. Kxf2 Nxe4+ 7. Kg1 Qh4 leaves White’s exposed king defenseless.',
  },
  {
    id: 'blackburne-shilling',
    name: 'Blackburne Shilling Trap',
    eco: 'C50',
    side: 'b',
    description:
      'Black dangles the e5 pawn with ...Nd4; if White takes twice on e5 and f7, Black delivers a brutal smothered checkmate in 7 moves.',
    movesSan: [
      'e4', 'e5',
      'Nf3', 'Nc6',
      'Bc4', 'Nd4',
      'Nxe5', 'Qg5',
      'Nxf7', 'Qxg2',
      'Rf1', 'Qxe4+',
      'Be2', 'Nf3#',
    ],
    keyTrapPly: 7,
    tip: 'After 4. Nxe5? strike immediately with 4...Qg5! hitting g2 and e5; 5. Nxf7 Qxg2 6. Rf1 Qxe4+ 7. Be2 ends in 7...Nf3# smothered mate.',
  },
  {
    id: 'mortimer-trap',
    name: 'Mortimer Trap (Ruy Lopez)',
    eco: 'C65',
    side: 'b',
    description:
      'A sneaky Ruy Lopez Berlin sideline where 4...Ne7? lures White into grabbing on e5, only to walk into ...c6 and ...Qa5+ winning a piece.',
    movesSan: [
      'e4', 'e5',
      'Nf3', 'Nc6',
      'Bb5', 'Nf6',
      'd3', 'Ne7',
      'Nxe5', 'c6',
      'Ba4', 'Qa5+',
      'Nc3', 'Qxe5',
    ],
    keyTrapPly: 9,
    tip: 'Play 5...c6! pushing the bishop to a4, then fork king and knight cleanly with 6...Qa5+ and win the e5 knight.',
  },
  {
    id: 'kieninger-trap',
    name: 'Budapest Kieninger Trap',
    eco: 'A52',
    side: 'b',
    description:
      'In the Budapest Gambit, Black pins the d2 knight with ...Bb4+ and ...Qe7 so capturing on e5 walks straight into ...Nd3#.',
    movesSan: [
      'd4', 'Nf6',
      'c4', 'e5',
      'dxe5', 'Ng4',
      'Bf4', 'Nc6',
      'Nf3', 'Bb4+',
      'Nbd2', 'Qe7',
      'a3', 'Ngxe5',
      'axb4', 'Nd3#',
    ],
    keyTrapPly: 13,
    tip: 'Sacrifice the bishop with 7...Ngxe5! If White takes greedily with 8. axb4??, 8...Nd3# is an instant smothered checkmate.',
  },
] as const;
