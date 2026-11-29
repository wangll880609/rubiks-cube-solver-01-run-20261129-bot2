// Rubik's Cube solver — Kociemba two-phase search, written from scratch.
//
// Entry point: main.ts at the repository root, run as `node main.ts` (Node 22,
// erasable TypeScript only). It reads one scrambled cube per directory in the
// input directory (default /input, or MAKEFUN_INPUT_DIR), each holding a
// 54-letter facelet string in cube.txt, and writes a move string to
// <output>/<id>/solution.txt for each (default /output, or MAKEFUN_OUTPUT_DIR).
//
// Method: Herbert Kociemba's two-phase algorithm. Phase 1 drives the cube into
// the subgroup <U, D, R2, F2, L2, B2> (all corners and edges oriented, the four
// middle-slice edges back in the slice); phase 2 solves inside that subgroup.
// Both phases are iterative-deepening depth-first searches guided by combined
// pruning tables (slice x orientation for phase 1; tracked-piece coordinate x
// slice permutation x parity for phase 2), built at run time by breadth-first
// search from the solved state, so the repository ships no lookup data.
//
// Determinism: the search budget is counted in nodes, never wall-clock time,
// so two runs produce byte-identical output. Set RUBIKS_SELFTEST=1 to run the
// built-in checks (coordinate round-trips, move-table agreement with direct
// cubie application, pruning-table reachability, isolated subgroup solve)
// instead of solving; the grader never sets that variable.
//
// Budget: TOTAL_NODES search nodes shared across the whole set, split evenly
// over the cubes that are still unsolved, with whatever a cube does not spend
// rolling over to the ones after it. The first solution found for a cube is
// written out at once and rewritten whenever a shorter one turns up, so even
// a run cut short leaves a valid answer for every cube it reached.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube model

const FACES = 'URFDLB';

// The six clockwise quarter turns, as cubie permutations plus orientation
// deltas. A cube state is cp/co for the 8 corners and ep/eo for the 12 edges;
// applying a turn sends the piece now at slot `to` to the piece that was at
// slot move.cp[to], twisting it by move.co[to] (corners) or flipping it by
// move.eo[to] (edges). Corner slots URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB;
// edge slots UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
const BASIC: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Facelet positions (0-based into the 54-letter string) of each corner and
// edge, in slot order, and the colour letters of each piece.
const facelet = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [facelet('U', 9), facelet('R', 1), facelet('F', 3)],
  [facelet('U', 7), facelet('F', 1), facelet('L', 3)],
  [facelet('U', 1), facelet('L', 1), facelet('B', 3)],
  [facelet('U', 3), facelet('B', 1), facelet('R', 3)],
  [facelet('D', 3), facelet('F', 9), facelet('R', 7)],
  [facelet('D', 1), facelet('L', 9), facelet('F', 7)],
  [facelet('D', 7), facelet('B', 9), facelet('L', 7)],
  [facelet('D', 9), facelet('R', 9), facelet('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [facelet('U', 6), facelet('R', 2)],
  [facelet('U', 8), facelet('F', 2)],
  [facelet('U', 4), facelet('L', 2)],
  [facelet('U', 2), facelet('B', 2)],
  [facelet('D', 6), facelet('R', 8)],
  [facelet('D', 2), facelet('F', 8)],
  [facelet('D', 4), facelet('L', 8)],
  [facelet('D', 8), facelet('B', 8)],
  [facelet('F', 6), facelet('R', 4)],
  [facelet('F', 4), facelet('L', 6)],
  [facelet('B', 6), facelet('L', 4)],
  [facelet('B', 4), facelet('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Move numbering: face * 3 + power, power 0 a quarter turn, 1 a half turn,
// 2 a counter-clockwise quarter turn. 18 moves in all.
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const isQuarterTurn = (m: number): boolean => m % 3 !== 1;

class Cube {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  // Apply one clockwise quarter turn of face f (0..5).
  turnFace(f: number): Cube {
    const mv = BASIC[f];
    const cp = new Array<number>(8);
    const co = new Array<number>(8);
    for (let to = 0; to < 8; to++) {
      const from = mv.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + mv.co[to]) % 3;
    }
    const ep = new Array<number>(12);
    const eo = new Array<number>(12);
    for (let to = 0; to < 12; to++) {
      const from = mv.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + mv.eo[to]) % 2;
    }
    this.cp = cp;
    this.co = co;
    this.ep = ep;
    this.eo = eo;
    return this;
  }
  // Apply move number m (0..17).
  turn(m: number): Cube {
    const face = (m / 3) | 0;
    const times = (m % 3) + 1;
    for (let k = 0; k < times; k++) this.turnFace(face);
    return this;
  }
  apply(moves: number[]): Cube {
    for (const m of moves) this.turn(m);
    return this;
  }
  isSolved(): boolean {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  toFacelets(): string {
    const out = new Array<string>(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++)
      for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    for (let i = 0; i < 12; i++)
      for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    return out.join('');
  }
  static fromFacelets(s: string): Cube | null {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set<number>();
    for (let i = 0; i < 8; i++) {
      // Orientation is where the U/D colour sits: facelet 0 of the corner's
      // three facelets is its U/D one by the table's construction.
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
      const j = CORNER_COLOR.findIndex(
        (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
      );
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set<number>();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELET[i][0]];
      const b = s[EDGE_FACELET[i][1]];
      let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

// ------------------------------------------------------------------ combinatorics

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function cnk(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return Math.round(r);
}

// Rank of a k-subset of n slots. Two conventions, both with the solved
// state at rank 0:
// - "forward" (colex): scanning left to right, when the k-th chosen slot
//   (1-based) sits at position j, add C(j, k). The first k slots rank 0.
// - "reverse": scanning left to right, when a slot is chosen, add C(slots
//   left after it, still to choose). The last k slots rank 0.
// Each pair is checked against the other over every subset in the self-test.
function combRankFwd(selected: boolean[]): number {
  let rank = 0;
  let k = 0;
  for (let j = 0; j < selected.length; j++) {
    if (selected[j]) {
      k++;
      rank += cnk(j, k);
    }
  }
  return rank;
}
function combUnrankFwd(rank: number, n: number, k: number): boolean[] {
  const sel = new Array<boolean>(n).fill(false);
  let need = k;
  for (let j = n - 1; j >= 0; j--) {
    if (need === 0) break;
    const c = cnk(j, need);
    if (rank >= c) {
      sel[j] = true;
      rank -= c;
      need--;
    }
  }
  return sel;
}
function combRankRev(selected: boolean[]): number {
  const n = selected.length;
  let rank = 0;
  let need = 0;
  for (const s of selected) if (s) need++;
  for (let j = 0; j < n; j++) {
    if (selected[j]) {
      rank += cnk(n - 1 - j, need);
      need--;
    }
  }
  return rank;
}
function combUnrankRev(rank: number, n: number, k: number): boolean[] {
  const sel = new Array<boolean>(n).fill(false);
  let need = k;
  for (let j = 0; j < n; j++) {
    if (need === 0) break;
    const c = cnk(n - 1 - j, need);
    if (rank >= c) {
      sel[j] = true;
      rank -= c;
      need--;
    }
  }
  return sel;
}

// Lehmer code of a permutation of 0..m-1 (factorial number system).
function permRank(seq: number[]): number {
  const m = seq.length;
  const used = new Array<boolean>(m).fill(false);
  let rank = 0;
  for (let i = 0; i < m; i++) {
    let smaller = 0;
    for (let v = 0; v < seq[i]; v++) if (!used[v]) smaller++;
    rank = rank * (m - i) + smaller;
    used[seq[i]] = true;
  }
  return rank;
}
function permUnrank(rank: number, m: number): number[] {
  const avail: number[] = [];
  for (let v = 0; v < m; v++) avail.push(v);
  const seq: number[] = [];
  for (let i = 0; i < m; i++) {
    const f = FACT[m - 1 - i];
    const q = (rank / f) | 0;
    rank -= q * f;
    seq.push(avail.splice(q, 1)[0]);
  }
  return seq;
}

// ------------------------------------------------------------------ coordinates
//
// Phase 1: twist (corner orientation, 3^7 = 2187), flip (edge orientation,
// 2^11 = 2048), slice (the four middle-slice edges FR, FL, BL, BR: their
// slots among the 12, C(12,4) = 495, times their order, 4! = 24, so 11880).
// Phase 2: corner6 / edge6 — where the six tracked pieces (corners URF..DLF,
// edges UR..DF) sit among their eight slots and in what order: C(8,6) = 28
// slot choices times 6! = 720 orders, 20160 each — plus the slice order
// (24) and the parity of the whole corner permutation (2).

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 11880;
const N_SLICE_POS = 495;
const N_TRACK = 20160;

function twistOf(c: Cube): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
}
function twistSet(c: Cube, v: number): void {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    const o = v % 3;
    v = (v / 3) | 0;
    c.co[i] = o;
    parity += o;
  }
  c.co[7] = (3 - (parity % 3)) % 3;
}
function flipOf(c: Cube): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
}
function flipSet(c: Cube, v: number): void {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    const o = v % 2;
    v = (v / 2) | 0;
    c.eo[i] = o;
    parity += o;
  }
  c.eo[11] = (2 - (parity % 2)) % 2;
}

// Full slice coordinate: index = slicePos * 24 + slicePerm. The slice
// position ranks the four slice-edge slots with the reverse convention, so
// the solved slots {8, 9, 10, 11} rank 0.
function sliceOf(c: Cube): number {
  const sel = new Array<boolean>(12).fill(false);
  const seq: number[] = [];
  for (let j = 0; j < 12; j++) {
    if (c.ep[j] >= 8) {
      sel[j] = true;
      seq.push(c.ep[j] - 8);
    }
  }
  return combRankRev(sel) * 24 + permRank(seq);
}
function sliceSet(c: Cube, idx: number): void {
  const slots = combUnrankRev((idx / 24) | 0, 12, 4);
  const order = permUnrank(idx % 24, 4);
  let t = 0;
  let u = 0;
  for (let j = 0; j < 12; j++) {
    if (slots[j]) c.ep[j] = order[t++] + 8;
    else c.ep[j] = u++;
  }
  for (let j = 0; j < 12; j++) c.eo[j] = 0;
}

// Six-of-eight coordinate: index = slot-choice * 720 + order (Lehmer) of the
// six tracked pieces as they appear scanning the eight slots left to right.
// The slot choice uses the forward convention, so the solved slots
// {0, 1, 2, 3, 4, 5} rank 0. The two untracked pieces fill the remaining
// slots in ascending order. Only meaningful while every tracked piece sits
// inside the eight slots — true for corners in any cube, and for the UD
// edges exactly inside the subgroup, which is the only place the edge
// coordinate is read.
function trackOf(perm: number[], tracked: (p: number) => boolean): number {
  const sel = new Array<boolean>(8).fill(false);
  const seq: number[] = [];
  for (let j = 0; j < 8; j++) {
    if (tracked(perm[j])) {
      sel[j] = true;
      seq.push(perm[j]);
    }
  }
  return combRankFwd(sel) * 720 + permRank(seq);
}
function trackSet(perm: number[], idx: number): void {
  const slots = combUnrankFwd((idx / 720) | 0, 8, 6);
  const order = permUnrank(idx % 720, 6);
  let t = 0;
  let u = 6;
  for (let j = 0; j < 8; j++) {
    if (slots[j]) perm[j] = order[t++];
    else perm[j] = u++;
  }
}
const corner6Of = (c: Cube): number => trackOf(c.cp, (p) => p <= 5);
const edge6Of = (c: Cube): number => trackOf(c.ep, (p) => p <= 5);

// Three-piece edge coordinate, for the replay into the subgroup: where three
// given edges sit among all twelve slots and in what order.
// Index = slot-choice * 6 + order; C(12,3) = 220 choices, 1320 in all. This
// one is meaningful for any cube, so the phase-1 path can be replayed
// through it and the two halves (UR, UF, UL) and (UB, DR, DF) merged into
// the six-piece coordinate once the cube is inside the subgroup.
function coord3Of(c: Cube, lo: number, hi: number): number {
  const sel = new Array<boolean>(12).fill(false);
  const seq: number[] = [];
  for (let j = 0; j < 12; j++) {
    if (c.ep[j] >= lo && c.ep[j] <= hi) {
      sel[j] = true;
      seq.push(c.ep[j] - lo);
    }
  }
  return combRankFwd(sel) * 6 + permRank(seq);
}
function coord3Set(c: Cube, idx: number, lo: number, hi: number): void {
  const slots = combUnrankFwd((idx / 6) | 0, 12, 3);
  const order = permUnrank(idx % 6, 3);
  let t = 0;
  let u = 0;
  const rest: number[] = [];
  for (let p = 0; p < 12; p++) if (p < lo || p > hi) rest.push(p);
  for (let j = 0; j < 12; j++) {
    if (slots[j]) c.ep[j] = order[t++] + lo;
    else c.ep[j] = rest[u++];
  }
  for (let j = 0; j < 12; j++) c.eo[j] = 0;
}
// Merge the two three-piece coordinates into the six-piece edge coordinate.
// Only valid inside the subgroup, where all six tracked edges sit in the
// eight UD slots.
function mergeEdge6(urtoul: number, ubtodf: number): number {
  const arr = new Array<number>(8).fill(-1);
  for (const [idx, lo] of [
    [urtoul, 0],
    [ubtodf, 3],
  ] as const) {
    const slots = combUnrankFwd((idx / 6) | 0, 12, 3);
    const order = permUnrank(idx % 6, 3);
    let t = 0;
    for (let j = 0; j < 12; j++) {
      if (slots[j] && j < 8) arr[j] = order[t++] + lo;
    }
  }
  let u = 6;
  for (let j = 0; j < 8; j++) if (arr[j] < 0) arr[j] = u++;
  return trackOf(arr, (p) => p <= 5);
}

// Parity of the whole corner permutation (inversion count mod 2). A quarter
// turn cycles four corners (odd), a half turn is two swaps (even).
function cornerParity(c: Cube): number {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ------------------------------------------------------------------ move tables

const ALL_MOVES: number[] = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);
// Phase 2 moves only: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Each table maps (coordinate, move) to the coordinate after the move, built
// by decoding the coordinate into a cube, turning it, and reading it back.
// `moves` lists the moves the table needs entries for (the edge six-piece
// table only ever moves inside the subgroup, so it is built for those ten).
function buildMoveTable(
  size: number,
  set: (c: Cube, idx: number) => void,
  get: (c: Cube) => number,
  moves: number[] = ALL_MOVES,
): Int32Array {
  const tab = new Int32Array(size * 18);
  const cube = new Cube();
  for (let i = 0; i < size; i++) {
    for (const m of moves) {
      // Reset the whole cube, then set only the coordinate this table tracks.
      cube.cp = [0, 1, 2, 3, 4, 5, 6, 7];
      cube.co = [0, 0, 0, 0, 0, 0, 0, 0];
      cube.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      cube.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      set(cube, i);
      cube.turn(m);
      tab[i * 18 + m] = get(cube);
    }
  }
  return tab;
}

// ------------------------------------------------------------------ pruning tables

// Breadth-first distances from the solved state over a projected state
// space. `step` maps (projected index, move) to the next projected index;
// the table holds the shortest distance, 255 where unreachable (the
// self-test asserts none remain).
function buildPrune(size: number, moves: number[], step: (i: number, m: number) => number): Uint8Array {
  const tab = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  tab[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const cur = queue[head++];
    const d = tab[cur];
    for (const m of moves) {
      const nxt = step(cur, m);
      if (tab[nxt] === 255) {
        tab[nxt] = d + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return tab;
}

// Moves allowed after a move of face `last` (6 = none yet): never the same
// L, F then B — opposite turns commute, so any solution reorders into this
// form without growing longer.
function allowedAfter(last: number): number[] {
  const out: number[] = [];
  for (let face = 0; face < 6; face++) {
    if (last !== 6 && (face === last || face === last - 3)) continue;
    for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  }
  return out;
}
const NEXT1: number[][] = [];
const NEXT2: number[][] = [];
for (let last = 0; last < 7; last++) {
  NEXT1.push(allowedAfter(last));
  NEXT2.push(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)));
}

const N_COORD3 = 1320;

interface Tables {
  twistMove: Int32Array;
  flipMove: Int32Array;
  sliceMove: Int32Array;
  corner6Move: Int32Array;
  edge6Move: Int32Array;
  urtoulMove: Int32Array;
  ubtodfMove: Int32Array;
  sliceTwist: Uint8Array;
  sliceFlip: Uint8Array;
  cornerPrune: Uint8Array;
  edgePrune: Uint8Array;
}

let TABLES: Tables | null = null;

function initTables(): Tables {
  if (TABLES !== null) return TABLES;
  const twistMove = buildMoveTable(N_TWIST, twistSet, twistOf);
  const flipMove = buildMoveTable(N_FLIP, flipSet, flipOf);
  const sliceMove = buildMoveTable(N_SLICE, sliceSet, sliceOf);
  const corner6Move = buildMoveTable(N_TRACK, (c, i) => trackSet(c.cp, i), corner6Of);
  const edge6Move = buildMoveTable(N_TRACK, (c, i) => trackSet(c.ep, i), edge6Of, MOVES2);
  const urtoulMove = buildMoveTable(N_COORD3, (c, i) => coord3Set(c, i, 0, 2), (c) => coord3Of(c, 0, 2));
  const ubtodfMove = buildMoveTable(N_COORD3, (c, i) => coord3Set(c, i, 3, 5), (c) => coord3Of(c, 3, 5));

  // Phase-1 bounds: slice position crossed with each orientation.
  // Index = orientation * 495 + slicePos.
  const sliceTwist = buildPrune(N_SLICE_POS * N_TWIST, ALL_MOVES, (i, m) => {
    const twist = (i / N_SLICE_POS) | 0;
    const slicePos = i % N_SLICE_POS;
    const nextSlice = (sliceMove[slicePos * 24 * 18 + m] / 24) | 0;
    return twistMove[twist * 18 + m] * N_SLICE_POS + nextSlice;
  });
  const sliceFlip = buildPrune(N_SLICE_POS * N_FLIP, ALL_MOVES, (i, m) => {
    const flip = (i / N_SLICE_POS) | 0;
    const slicePos = i % N_SLICE_POS;
    const nextSlice = (sliceMove[slicePos * 24 * 18 + m] / 24) | 0;
    return flipMove[flip * 18 + m] * N_SLICE_POS + nextSlice;
  });

  // Phase-2 bounds: tracked coordinate crossed with slice order and parity.
  // Index = ((tracked * 24) + slicePerm) * 2 + parity. The slice order after
  // a move does not depend on the slice position, so the step reads it from
  // the slice table at position 0.
  const pruneStep = (coordMove: Int32Array) => (i: number, m: number): number => {
    const parity = i % 2;
    const slicePerm = ((i / 2) | 0) % 24;
    const coord = (i / 48) | 0;
    const nextCoord = coordMove[coord * 18 + m];
    const nextSlicePerm = sliceMove[slicePerm * 18 + m] % 24;
    const nextParity = parity ^ (isQuarterTurn(m) ? 1 : 0);
    return (nextCoord * 24 + nextSlicePerm) * 2 + nextParity;
  };
  const cornerPrune = buildPrune(N_TRACK * 24 * 2, MOVES2, pruneStep(corner6Move));
  const edgePrune = buildPrune(N_TRACK * 24 * 2, MOVES2, pruneStep(edge6Move));

  TABLES = { twistMove, flipMove, sliceMove, corner6Move, edge6Move, urtoulMove, ubtodfMove, sliceTwist, sliceFlip, cornerPrune, edgePrune };
  return TABLES;
}

// ------------------------------------------------------------------ the search

interface SolveResult {
  moves: number[] | null;
  nodes: number;
}

// Solve one cube within a node budget. Returns the shortest solution found
// (at most 22 moves), or null when the budget ran out first. Every call
// starts from the cube's phase-1 lower bound and works upward; whenever a
// shorter solution turns up, `onBest` is called at once so the driver can
// write it out immediately.
function solveCube(cube: Cube, nodeCap: number, onBest?: (moves: number[]) => void): SolveResult {
  const T = initTables();
  const flip0 = flipOf(cube);
  const twist0 = twistOf(cube);
  const slice0 = sliceOf(cube);
  const slicePos0 = (slice0 / 24) | 0;
  const corner60 = corner6Of(cube);
  const urtoul0 = coord3Of(cube, 0, 2);
  const ubtodf0 = coord3Of(cube, 3, 5);
  const parity0 = cornerParity(cube);

  const path = new Int8Array(40);
  let best: number[] | null = null;
  let bestLen = 23; // accept solutions of at most 22 moves
  let spent = 0;
  let stop = false;

  const dist1 = (flip: number, twist: number, slicePos: number): number => {
    const a = T.sliceFlip[flip * N_SLICE_POS + slicePos];
    const b = T.sliceTwist[twist * N_SLICE_POS + slicePos];
    return a > b ? a : b;
  };
  const dist2 = (c6: number, e6: number, slicePerm: number, parity: number): number => {
    const a = T.cornerPrune[(c6 * 24 + slicePerm) * 2 + parity];
    const b = T.edgePrune[(e6 * 24 + slicePerm) * 2 + parity];
    return a > b ? a : b;
  };

  // Exact-depth search inside the subgroup. `slicePerm` is the order of the
  // four slice edges; the slice position stays 0 here, so the slice table is
  // read at position 0 and only its remainder (mod 24) kept.
  function phase2(depth: number, togo: number, c6: number, e6: number, slicePerm: number, parity: number, last: number): boolean {
    if (++spent > nodeCap) {
      stop = true;
      return false;
    }
    const h = dist2(c6, e6, slicePerm, parity);
    if (togo === 0) return h === 0;
    if (h > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        phase2(
          depth + 1,
          togo - 1,
          T.corner6Move[c6 * 18 + m],
          T.edge6Move[e6 * 18 + m],
          T.sliceMove[slicePerm * 18 + m] % 24,
          parity ^ (isQuarterTurn(m) ? 1 : 0),
          (m / 3) | 0,
        )
      )
        return true;
      if (stop) return false;
    }
    return false;
  }

  // A phase-1 path of length d1 has reached the subgroup: replay it through
  // the tables (the edge coordinate via its two three-piece halves, merged
  // once inside), then try exact phase-2 depths from the lower bound up.
  function startPhase2(d1: number): void {
    let c6 = corner60;
    let sliceIdx = slice0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      c6 = T.corner6Move[c6 * 18 + m];
      sliceIdx = T.sliceMove[sliceIdx * 18 + m];
      parity = parity ^ (isQuarterTurn(m) ? 1 : 0);
      urtoul = T.urtoulMove[urtoul * 18 + m];
      ubtodf = T.ubtodfMove[ubtodf * 18 + m];
    }
    const e6 = mergeEdge6(urtoul, ubtodf);
    const slicePerm = sliceIdx % 24;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(c6, e6, slicePerm, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, c6, e6, slicePerm, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (onBest !== undefined) onBest(best);
        return;
      }
      if (stop) return;
    }
  }

  // Iterative-deepening phase 1 to exactly `togo` moves.
  function phase1(depth: number, togo: number, flip: number, twist: number, slicePos: number, last: number): void {
    if (++spent > nodeCap) {
      stop = true;
      return;
    }
    if (togo === 0) {
      // In the subgroup. Skip the state when its last phase-1 move is itself
      // a subgroup move: that solution is reachable with a shorter phase 1.
      // Depth 0 (an already-subgroup cube) is always tried.
      if (dist1(flip, twist, slicePos) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slicePos) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1,
        togo - 1,
        T.flipMove[flip * 18 + m],
        T.twistMove[twist * 18 + m],
        (T.sliceMove[slicePos * 24 * 18 + m] / 24) | 0,
        (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  const h1 = dist1(flip0, twist0, slicePos0);
  for (let d1 = h1; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slicePos0, 6);
  }
  return { moves: best, nodes: spent > nodeCap ? nodeCap : spent };
}

// ------------------------------------------------------------------ self-tests

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function check(cond: boolean, label: string, failures: string[]): void {
  if (!cond) failures.push(label);
}

function runSelfTests(): void {
  const failures: string[] = [];
  const T = initTables();

  // 1. Coordinate round-trips over every value.
  {
    const c = new Cube();
    for (let i = 0; i < N_TWIST; i++) {
      twistSet(c, i);
      check(twistOf(c) === i, `twist round-trip ${i}`, failures);
    }
    for (let i = 0; i < N_FLIP; i++) {
      flipSet(c, i);
      check(flipOf(c) === i, `flip round-trip ${i}`, failures);
    }
    for (let i = 0; i < N_SLICE; i++) {
      sliceSet(c, i);
      check(sliceOf(c) === i, `slice round-trip ${i}`, failures);
    }
    for (let i = 0; i < N_TRACK; i++) {
      trackSet(c.cp, i);
      check(corner6Of(c) === i, `corner6 round-trip ${i}`, failures);
      trackSet(c.ep, i);
      check(edge6Of(c) === i, `edge6 round-trip ${i}`, failures);
    }
    for (let i = 0; i < N_COORD3; i++) {
      coord3Set(c, i, 0, 2);
      check(coord3Of(c, 0, 2) === i, `coord3(0-2) round-trip ${i}`, failures);
      coord3Set(c, i, 3, 5);
      check(coord3Of(c, 3, 5) === i, `coord3(3-5) round-trip ${i}`, failures);
    }
    // Combination ranks cover every subset exactly once.
    for (let k = 0; k < 2; k++) {
      const n = k === 0 ? 8 : 12;
      const kk = k === 0 ? 6 : 4;
      const seen = new Set<number>();
      const total = cnk(n, kk);
      for (let mask = 0; mask < 1 << n; mask++) {
        const sel = new Array<boolean>(n).fill(false);
        let cnt = 0;
        for (let j = 0; j < n; j++) if (mask & (1 << j)) {
          sel[j] = true;
          cnt++;
        }
        if (cnt !== kk) continue;
        const r = k === 0 ? combRankFwd(sel) : combRankRev(sel);
        seen.add(r);
        const back = k === 0 ? combUnrankFwd(r, n, kk) : combUnrankRev(r, n, kk);
        check(back.every((v, j) => v === sel[j]), `comb round-trip ${k} mask ${mask}`, failures);
      }
      check(seen.size === total, `comb ranks cover 0..${total - 1} (${k})`, failures);
    }
    // Solved cube reads 0 in every coordinate whose pieces start in the
    // first slots; the (UB, DR, DF) triple starts in slots 3, 4, 5, whose
    // forward combination rank is 19, so its coordinate reads 19 * 6 = 114.
    const s = new Cube();
    check(
      twistOf(s) === 0 && flipOf(s) === 0 && sliceOf(s) === 0 && corner6Of(s) === 0 && edge6Of(s) === 0 &&
        coord3Of(s, 0, 2) === 0 && coord3Of(s, 3, 5) === 114 && cornerParity(s) === 0,
      'solved cube reads its expected coordinates',
      failures,
    );
  }

  // 2. Move tables agree with direct cubie application on random states.
  {
    const rnd = mulberry32(20261129);
    const solvedFacelets = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';
    for (let trial = 0; trial < 200; trial++) {
      const c = new Cube();
      const scramble: number[] = [];
      for (let k = 0; k < 25; k++) scramble.push((rnd() * 18) | 0);
      c.apply(scramble);
      check(c.toFacelets().length === 54, 'facelet length', failures);
      const back = Cube.fromFacelets(c.toFacelets());
      check(back !== null && back.toFacelets() === c.toFacelets(), `facelet round-trip trial ${trial}`, failures);
      for (let m = 0; m < 18; m++) {
        const d = new Cube();
        d.cp = c.cp.slice();
        d.co = c.co.slice();
        d.ep = c.ep.slice();
        d.eo = c.eo.slice();
        d.turn(m);
        check(T.twistMove[twistOf(c) * 18 + m] === twistOf(d), `twist table trial ${trial} move ${m}`, failures);
        check(T.flipMove[flipOf(c) * 18 + m] === flipOf(d), `flip table trial ${trial} move ${m}`, failures);
        check(T.sliceMove[sliceOf(c) * 18 + m] === sliceOf(d), `slice table trial ${trial} move ${m}`, failures);
        check(T.corner6Move[corner6Of(c) * 18 + m] === corner6Of(d), `corner6 table trial ${trial} move ${m}`, failures);
        check(T.urtoulMove[coord3Of(c, 0, 2) * 18 + m] === coord3Of(d, 0, 2), `coord3(0-2) table trial ${trial} move ${m}`, failures);
        check(T.ubtodfMove[coord3Of(c, 3, 5) * 18 + m] === coord3Of(d, 3, 5), `coord3(3-5) table trial ${trial} move ${m}`, failures);
      }
      // Edge six-piece table: only subgroup moves, only from subgroup states.
      const g = new Cube();
      for (let k = 0; k < 12; k++) g.turn(MOVES2[(rnd() * 10) | 0]);
      check(edge6Of(g) === mergeEdge6(coord3Of(g, 0, 2), coord3Of(g, 3, 5)), `merge trial ${trial}`, failures);
      for (const m of MOVES2) {
        const d = new Cube();
        d.cp = g.cp.slice();
        d.co = g.co.slice();
        d.ep = g.ep.slice();
        d.eo = g.eo.slice();
        d.turn(m);
        check(T.edge6Move[edge6Of(g) * 18 + m] === edge6Of(d), `edge6 table trial ${trial} move ${m}`, failures);
      }
    }
    // Move identities: four quarter turns restore; R U R' U' six times restores.
    for (let f = 0; f < 6; f++) {
      const c = new Cube();
      for (let k = 0; k < 4; k++) c.turnFace(f);
      check(c.isSolved(), `face ${f} x4 identity`, failures);
    }
    const c = new Cube();
    const seq = [3, 0, 5, 2]; // R U R' U' as move numbers: R=3, U=0, R'=5, U'=2
    for (let k = 0; k < 6; k++) for (const m of seq) c.turn(m);
    check(c.isSolved(), "R U R' U' x6 identity", failures);
    check(Cube.fromFacelets(solvedFacelets)?.isSolved() === true, 'solved facelets parse', failures);
  }

  // 3. Pruning tables fully reachable; report maxima.
  {
    const maxes: Record<string, number> = {};
    for (const [name, tab] of [
      ['sliceTwist', T.sliceTwist],
      ['sliceFlip', T.sliceFlip],
      ['cornerPrune', T.cornerPrune],
      ['edgePrune', T.edgePrune],
    ] as const) {
      let unreachable = 0;
      let max = 0;
      for (let i = 0; i < tab.length; i++) {
        if (tab[i] === 255) unreachable++;
        else if (tab[i] > max) max = tab[i];
      }
      maxes[name] = max;
      check(unreachable === 0, `${name} unreachable=${unreachable}`, failures);
    }
    console.log('prune maxima: ' + JSON.stringify(maxes));
  }

  // 4. Isolated subgroup solve: six subgroup moves from solved must solve
  // within a small budget, through the h1=0 / empty-path entry. Also the
  // solved cube itself must answer zero moves.
  {
    const g1 = new Cube();
    g1.apply([0, 4, 7, 11, 13, 16]); // U R2 F2 D' L2 B2
    const r = solveCube(g1, 1000000);
    check(r.moves !== null, 'isolated G1 state solved', failures);
    if (r.moves !== null) {
      check(r.moves.length <= 6, `isolated G1 length ${r.moves.length} <= 6`, failures);
      const v = new Cube();
      v.apply([0, 4, 7, 11, 13, 16]);
      v.apply(r.moves);
      check(v.isSolved(), 'isolated G1 solution verifies', failures);
      console.log('isolated G1: ' + r.moves.map(moveName).join(' ') + ` (${r.moves.length} moves, ${r.nodes} nodes)`);
    }
    const s = solveCube(new Cube(), 1000);
    check(s.moves !== null && s.moves.length === 0, 'solved cube answers 0 moves', failures);
  }

  if (failures.length > 0) {
    console.log(`SELFTEST FAIL (${failures.length}):`);
    for (const f of failures.slice(0, 20)) console.log('  - ' + f);
    process.exit(1);
  }
  console.log('SELFTEST PASS');
}

// ------------------------------------------------------------------ driver

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Search nodes for the whole set. Measured locally at roughly 20M nodes/s;
// the grader's single CPU is assumed slower, so 200M nodes (about 10 s here)
// leaves a wide margin inside the 60 s wall budget.
const TOTAL_NODES = 200_000_000;

function main(): void {
  initTables();
  const ids = readdirSync(INPUT_DIR).sort();
  let spentTotal = 0;
  for (let k = 0; k < ids.length; k++) {
    const id = ids[k];
    const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = Cube.fromFacelets(text);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const outDir = join(OUTPUT_DIR, id);
    const writeBest = (moves: number[]): void => {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
    };
    const cubesLeft = ids.length - k;
    const cap = Math.floor((TOTAL_NODES - spentTotal) / cubesLeft);
    let r = solveCube(cube, cap, writeBest);
    spentTotal += r.nodes;
    if (r.moves === null && spentTotal < TOTAL_NODES) {
      // Safety net: a cube with no solution yet gets the whole remainder.
      const r2 = solveCube(cube, TOTAL_NODES - spentTotal, writeBest);
      spentTotal += r2.nodes;
      r = r2;
    }
    if (r.moves === null) {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, 'solution.txt'), '');
    }
    console.error(`${id}: ${r.moves === null ? 'UNSOLVED' : r.moves.length + ' moves'} (${r.nodes} nodes)`);
  }
  console.error(`total nodes: ${spentTotal} of ${TOTAL_NODES}`);
}

if (process.env.RUBIKS_SELFTEST) {
  runSelfTests();
} else {
  main();
}
