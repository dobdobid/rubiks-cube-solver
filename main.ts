// Rubik's Cube solver — my own implementation of Herbert Kociemba's two-phase
// algorithm, written from scratch for make.fun's rubiks-cube-solver-01-run-20261129.
//
// Idea: a scrambled cube is solved in two phases. Phase 1 turns the cube into
// the G1 subgroup (corners and edges oriented, the four middle-slice edges back
// in the middle slice) using any of the 18 face turns. Phase 2 finishes it using
// only the 10 turns that keep the cube inside G1. Both phases are searched with
// iterative deepening (IDA*) against exact pruning tables built here at startup
// by breadth-first search, so every step of the search is guided by how far the
// cube really is from the goal in each coordinate.
//
// To beat the house baseline (plain two-phase, first solution, one view of the
// cube) this solver tries harder for every cube, all inside fixed work budgets
// (never the wall clock — the grader runs the entry twice and the two runs must
// agree byte for byte):
//   * the quick first solution, so every cube is answered even if the rest is cut
//     short by the work budget,
//   * three orientations of the cube (the original, tipped forward, tipped left),
//     because the two-phase search finds different lengths from different axes,
//   * the inverse cube, whose solution, inverted, also solves the original,
//   * several phase-1 solutions per depth, each finished optimally in phase 2,
//     keeping the shortest total, with adjacent same-face moves merged at the end.
//
// The whole program is one file, Node's built-ins only, no network, no files
// outside /bot, /input and /output. It answers a set of 10 cubes in one run.
//
// Run: node main.ts, with MAKEFUN_INPUT_DIR and MAKEFUN_OUTPUT_DIR set (they
// default to /input and /output). Each instance <id>/cube.txt gets an answer at
// <id>/solution.txt: moves separated by spaces, half-turn metric.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------- cube model
// A cube is a 54-letter facelet string, faces in the order U, R, F, D, L, B,
// nine facelets each, row by row as the face is seen from outside (U up for the
// side faces, F at the bottom of U's picture and at the top of D's). The solved
// cube is UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB.

const SOLVED =
  'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';
const FACES = 'URFDLB';
// A move is a face number (0..5, U R F D L B) times 3 plus a power: 0 a clockwise
// quarter turn as seen looking at the face, 1 a half turn, 2 a counter-clockwise
// quarter turn. The half-turn metric counts each as one move.
const moveName = (m: number): string =>
  FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const ALL_MOVES: number[] = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);
// Phase 2 may only use turns that keep the cube inside G1: any turn of U or D,
// and half turns of R, L, F and B.
const G1_MOVES: number[] = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
// The face opposite each face (U<->D, R<->L, F<->B).
const OPP = [3, 4, 5, 0, 1, 2];

// One face turn as five 4-cycles of facelet indices (old -> new along each
// cycle). Derived by hand from the cube's net: the four corners and four edges
// of the turning face cycle round it, and the turning face itself rotates.
// Each cycle [a, b, c, d] means the sticker at a moves to b, b to c, c to d,
// d back to a. (Verified against the kit's reference cube on thousands of
// random move sequences during development.)
const FACE_CYCLES: number[][][] = [
  // U: U1 U3 U9 U7, U2 U6 U8 U4, B1 R1 F1 L1, R3 F3 L3 B3, B2 R2 F2 L2
  [[0, 2, 8, 6], [1, 5, 7, 3], [45, 9, 18, 36], [11, 20, 38, 47], [46, 10, 19, 37]],
  // R: D3 F3 U9 B1, F9 U9 B1 D9, R7 R1 R3 R9, U6 B4 D6 F6, R2 R6 R8 R4
  [[29, 20, 2, 51], [26, 8, 45, 35], [15, 9, 11, 17], [5, 48, 32, 23], [10, 14, 16, 12]],
  // F: U7 R1 D3 L9, F1 F3 F9 F7, L3 U9 R7 D1, U8 R4 D2 L6, F2 F6 F8 F4
  [[6, 9, 29, 44], [18, 20, 26, 24], [38, 8, 15, 27], [7, 12, 28, 41], [19, 23, 25, 21]],
  // D: D1 D3 D9 D7, D2 D6 D8 D4, L9 F9 R9 B9, F7 R7 B7 L7, F8 R8 B8 L8
  [[27, 29, 35, 33], [28, 32, 34, 30], [44, 26, 17, 53], [24, 15, 51, 42], [25, 16, 52, 43]],
  // L: U1 F1 D1 B9, L1 L3 L9 L7, B3 U7 F7 D7, U4 F4 D4 B6, L2 L6 L8 L4
  [[0, 18, 27, 53], [36, 38, 44, 42], [47, 6, 24, 33], [3, 21, 30, 50], [37, 41, 43, 39]],
  // B: U3 L1 D7 R9, B1 B3 B9 B7, R3 U1 L7 D9, U2 L4 D8 R6, B2 B6 B8 B4
  [[2, 36, 33, 17], [45, 47, 53, 51], [11, 0, 42, 35], [1, 39, 34, 14], [46, 50, 52, 48]],
];

/** Applies one face turn's cycles to a facelet array (in place). */
function applyCycles(a: string[], cycles: number[][]): void {
  for (const c of cycles) {
    const t = a[c[0]];
    a[c[0]] = a[c[3]];
    a[c[3]] = a[c[2]];
    a[c[2]] = a[c[1]];
    a[c[1]] = t;
  }
}

/** Applies move m (face * 3 + power) to a facelet array (in place). */
function turnFacelets(a: string[], m: number): void {
  const face = (m / 3) | 0;
  const times = m % 3 === 0 ? 1 : m % 3 === 1 ? 2 : 3;
  for (let t = 0; t < times; t++) applyCycles(a, FACE_CYCLES[face]);
}

// ---------------------------------------------------------------- coordinates
// The search works on coordinates of the cube, not on facelets. A corner is
// named by its three colours (U/D colour first); an edge by its two. The eight
// corner positions and twelve edge positions, each with its facelets in the
// same order as the colours are listed (U/D facelet first).

const CORNER_F: number[][] = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const CORNER_COL = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_F: number[][] = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const EDGE_COL = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface Cubie {
  cp: number[]; // corner permutation: which cubie sits at each corner position
  co: number[]; // corner orientation: 0 when the U/D colour is on the U/D face
  ep: number[]; // edge permutation
  eo: number[]; // edge orientation: 0 when the colours are in their listed order
}

/** Reads a facelet array into cubie form. */
function parseFacelets(s: string[]): Cubie {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  for (let i = 0; i < 8; i++) {
    const f = CORNER_F[i];
    const a = s[f[0]];
    const b = s[f[1]];
    const c = s[f[2]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      const col = CORNER_COL[k];
      if (
        (col[0] === a || col[0] === b || col[0] === c) &&
        (col[1] === a || col[1] === b || col[1] === c) &&
        (col[2] === a || col[2] === b || col[2] === c)
      ) {
        j = k;
        break;
      }
    }
    cp[i] = j;
    // The orientation is where the cubie's U/D colour sits among the three.
    const ud = CORNER_COL[j][0];
    co[i] = a === ud ? 0 : b === ud ? 1 : 2;
  }
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 12; i++) {
    const f = EDGE_F[i];
    const a = s[f[0]];
    const b = s[f[1]];
    let j = -1;
    for (let k = 0; k < 12; k++) {
      const col = EDGE_COL[k];
      if ((col[0] === a && col[1] === b) || (col[0] === b && col[1] === a)) {
        j = k;
        break;
      }
    }
    ep[i] = j;
    eo[i] = a === EDGE_COL[j][0] ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

/** Writes cubie form back out as a facelet string. */
function cubieToFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    const col = CORNER_COL[c.cp[i]];
    const f = CORNER_F[i];
    for (let n = 0; n < 3; n++) out[f[(n + c.co[i]) % 3]] = col[n];
  }
  for (let i = 0; i < 12; i++) {
    const col = EDGE_COL[c.ep[i]];
    const f = EDGE_F[i];
    for (let n = 0; n < 2; n++) out[f[(n + c.eo[i]) % 2]] = col[n];
  }
  return out.join('');
}

/** The inverse of a cube (the cube that undoes it), in cubie form. */
function invertCubie(c: Cubie): Cubie {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    cp[c.cp[i]] = i;
    co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[c.ep[i]] = i;
    eo[c.ep[i]] = c.eo[i];
  }
  return { cp, co, ep, eo };
}

// The six coordinates, each 0 exactly when its part of the cube is as solved.
// twist: the seven free corner orientations as a base-3 number (0..2186).
// flip: the eleven free edge orientations as a base-2 number (0..2047).
// slice: where the four middle-slice edges sit among the twelve edge places,
//   as a combination index, flipped so 0 is the solved placement (0..494).
// cperm: the corner permutation as a Lehmer code (0..40319).
// eperm: the permutation of the eight U/D edges as a Lehmer code (0..40319).
// sperm: the permutation of the four middle-slice edges as a Lehmer code (0..23).
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function comb(n: number, k: number): number {
  if (n < k || k < 0) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
function twistIndex(co: number[]): number {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + co[i];
  return v;
}
function flipIndex(eo: number[]): number {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + eo[i];
  return v;
}
function sliceIndex(ep: number[]): number {
  const p: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  return 494 - (comb(p[0], 1) + comb(p[1], 2) + comb(p[2], 3) + comb(p[3], 4));
}
function lehmer(p: number[]): number {
  let v = 0;
  for (let i = 0; i < p.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) smaller++;
    v += smaller * FACT[p.length - 1 - i];
  }
  return v;
}
function cpIndex(cp: number[]): number {
  return lehmer(cp);
}
function epUDIndex(ep: number[]): number {
  return lehmer(ep.slice(0, 8));
}
function spIndex(ep: number[]): number {
  return lehmer(ep.slice(8, 12).map((x) => x - 8));
}

/** All six coordinates of a facelet array at once. */
function coordsOf(s: string[]): { tw: number; fl: number; sl: number; cp: number; ep: number; sp: number } {
  const c = parseFacelets(s);
  return {
    tw: twistIndex(c.co),
    fl: flipIndex(c.eo),
    sl: sliceIndex(c.ep),
    cp: cpIndex(c.cp),
    ep: epUDIndex(c.ep),
    sp: spIndex(c.ep),
  };
}

// ------------------------------------------------------------------- tables
// A pruning table is built by breadth-first search from the solved cube over
// one move set: depth[v] is the fewest moves that reach coordinate value v,
// and trans[v][mi] is the value after move mi (mi indexes the move list, not
// the move number). Every coordinate is a true coordinate of the cube, so the
// value after a move depends only on the value before it and the move — the
// tables are exact, and taking the max of the three phase tables is an
// admissible heuristic for the search.

interface Table {
  depth: Uint8Array;
  trans: Int32Array;
  moves: number[]; // move numbers, in the order trans's columns use
}

function buildTable(
  size: number,
  moves: number[],
  extract: (s: string[]) => number,
): Table {
  const depth = new Uint8Array(size).fill(255);
  const trans = new Int32Array(size * moves.length).fill(-1);
  const start = SOLVED.split('');
  const startV = extract(start);
  depth[startV] = 0;
  // The queue holds facelet arrays with their coordinate value alongside.
  const qf: string[][] = [start];
  const qv: number[] = [startV];
  let head = 0;
  while (head < qf.length) {
    const f = qf[head];
    const v = qv[head];
    head++;
    const d = depth[v];
    for (let mi = 0; mi < moves.length; mi++) {
      const nf = f.slice();
      turnFacelets(nf, moves[mi]);
      const nv = extract(nf);
      trans[v * moves.length + mi] = nv;
      if (depth[nv] === 255) {
        depth[nv] = d + 1;
        qf.push(nf);
        qv.push(nv);
      }
    }
  }
  return { depth, trans, moves };
}

// The six tables, built once at startup. Phase 1 (any of the 18 turns):
// twist 2187, flip 2048, slice 495. Phase 2 (the 10 G1 turns only):
// corner permutation 40320, U/D edge permutation 40320, slice permutation 24.
let TW: Table;
let FL: Table;
let SL: Table;
let CP: Table;
let EP: Table;
let SP: Table;

// Combined phase-1 pruning tables: the distance to (coordinate 0, slice 0)
// in the PAIR space, which is a strictly stronger (larger) admissible
// heuristic than the max of the single-coordinate depths, because the pair
// distance captures how the two coordinates interact. SLFL is indexed by
// flip*495 + slice (2048*495 entries); SLTW by twist*495 + slice
// (2187*495 entries). They are built by BFS over the pair space, using the
// single-coordinate transition tables: a pair (a, b) moves under a turn m to
// (a.trans[m], b.trans[m]).
let SLFL: Uint8Array;
let SLTW: Uint8Array;

// Parity of a permutation: 0 for even, 1 for odd (inversion count mod 2).
// A quarter turn is a 4-cycle of corners (odd), a half turn is even, so the
// corner parity flips exactly on the quarter turns of U and D in G1.
function parityOfPerm(p: number[]): number {
  let inv = 0;
  for (let i = 0; i < p.length; i++) {
    for (let j = i + 1; j < p.length; j++) {
      if (p[i] > p[j]) inv++;
    }
  }
  return inv % 2;
}

// Combined phase-2 pruning tables: the distance to (coordinate 0, slice 0,
// parity 0) in the (coordinate, slice, parity) space, using only the G1
// turns. P2A pairs the U/D edge permutation with the slice permutation;
// P2B pairs the corner permutation with the slice permutation. As with the
// phase-1 pairs, the combined distance is a strictly stronger admissible
// heuristic than the max of the single-coordinate depths. The table is
// indexed by (a*24 + b)*2 + parity. The parity flips on the G1 quarter
// turns (U, U', D, D'), which are the G1_MOVES entries whose move number
// is not a double turn (move % 3 !== 1).
let P2A: Uint8Array;
let P2B: Uint8Array;

function buildPairParityDepth(a: Table, b: Table, sizeA: number, sizeB: number): Uint8Array {
  const size = sizeA * sizeB * 2;
  const depth = new Uint8Array(size).fill(255);
  const nMoves = a.moves.length;
  const flip: boolean[] = [];
  for (let mi = 0; mi < nMoves; mi++) flip.push(a.moves[mi] % 3 !== 1);
  const q: number[] = [0];
  depth[0] = 0;
  let head = 0;
  while (head < q.length) {
    const idx = q[head++];
    const d = depth[idx];
    const p = idx % 2;
    const ab = (idx / 2) | 0;
    const av = (ab / sizeB) | 0;
    const bv = ab % sizeB;
    for (let mi = 0; mi < nMoves; mi++) {
      const np = flip[mi] ? p ^ 1 : p;
      const nidx = (a.trans[av * nMoves + mi] * sizeB + b.trans[bv * nMoves + mi]) * 2 + np;
      if (depth[nidx] === 255) {
        depth[nidx] = d + 1;
        q.push(nidx);
      }
    }
  }
  return depth;
}

function buildPairDepth(a: Table, b: Table, sizeA: number, sizeB: number): Uint8Array {
  const size = sizeA * sizeB;
  const depth = new Uint8Array(size).fill(255);
  const nMoves = a.moves.length;
  const q: number[] = [0];
  depth[0] = 0;
  let head = 0;
  while (head < q.length) {
    const idx = q[head++];
    const d = depth[idx];
    const av = (idx / sizeB) | 0;
    const bv = idx % sizeB;
    for (let mi = 0; mi < nMoves; mi++) {
      const nidx = a.trans[av * nMoves + mi] * sizeB + b.trans[bv * nMoves + mi];
      if (depth[nidx] === 255) {
        depth[nidx] = d + 1;
        q.push(nidx);
      }
    }
  }
  return depth;
}

function buildTables(): void {
  TW = buildTable(2187, ALL_MOVES, (s) => twistIndex(parseFacelets(s).co));
  FL = buildTable(2048, ALL_MOVES, (s) => flipIndex(parseFacelets(s).eo));
  SL = buildTable(495, ALL_MOVES, (s) => sliceIndex(parseFacelets(s).ep));
  CP = buildTable(40320, G1_MOVES, (s) => cpIndex(parseFacelets(s).cp));
  EP = buildTable(40320, G1_MOVES, (s) => epUDIndex(parseFacelets(s).ep));
  SP = buildTable(24, G1_MOVES, (s) => spIndex(parseFacelets(s).ep));
  // Combined phase-1 pruning tables (see buildPairDepth above).
  SLFL = buildPairDepth(FL, SL, 2048, 495);
  SLTW = buildPairDepth(TW, SL, 2187, 495);
  // Combined phase-2 pruning tables (see buildPairParityDepth above).
  P2A = buildPairParityDepth(EP, SP, 40320, 24);
  P2B = buildPairParityDepth(CP, SP, 40320, 24);
}

// A fixed-seed generator, so the search order is the same on every run
// (the grader runs the entry twice and the outputs must match byte for byte).
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------- search
// The search is budgeted by nodes, never by the clock: a node budget is the
// same on every run, so the answers are too. A node is one recursive call.

interface SearchBudget {
  nodes: number; // nodes spent so far
  limit: number; // nodes allowed in total
}
function spent(b: SearchBudget): boolean {
  return b.nodes >= b.limit;
}

// Phase 1: depth-first search with iterative deepening. Collects up to
// maxSolutions distinct phase-1 move sequences of exactly `limit` moves that
// land in G1 (twist, flip and slice all 0). Moves are tried in the order
// given, which the caller shuffles per attempt for variety.
function collectPhase1(
  tw: number,
  fl: number,
  sl: number,
  limit: number,
  maxSolutions: number,
  order: number[],
  budget: SearchBudget,
): number[][] {
  const out: number[][] = [];
  const path: number[] = [];
  // lastFace / prevFace of the moves already in path, for the pruning below.
  function dfs(t: number, f: number, s: number, depth: number, lastFace: number, prevFace: number): void {
    if (out.length >= maxSolutions || spent(budget)) return;
    budget.nodes++;
    const h = Math.max(SLFL[f * 495 + s], SLTW[t * 495 + s]);
    if (depth + h > limit) return;
    if (h === 0) {
      if (depth === limit) out.push(path.slice());
      return;
    }
    if (depth === limit) return;
    for (let oi = 0; oi < order.length; oi++) {
      const m = order[oi];
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      // A B A with B opposite A is the same cube as A A B, so skip it.
      if (face === prevFace && OPP[lastFace] === prevFace) continue;
      path.push(m);
      dfs(
        TW.trans[t * 18 + m],
        FL.trans[f * 18 + m],
        SL.trans[s * 18 + m],
        depth + 1,
        face,
        lastFace,
      );
      path.pop();
      if (out.length >= maxSolutions || spent(budget)) return;
    }
  }
  dfs(tw, fl, sl, 0, -1, -1);
  return out;
}

// Phase 2: iterative deepening inside G1, returning the first (shortest)
// completion found, or null when none fits in maxDepth or the node budget.
function solvePhase2(
  cp: number,
  ep: number,
  sp: number,
  parity: number,
  maxDepth: number,
  budget: SearchBudget,
): number[] | null {
  const path: number[] = [];
  const order = G1_MOVES.slice();
  // Whether each G1 move (by index into order) is a quarter turn, which
  // flips the corner parity.
  const flip: boolean[] = order.map((m) => m % 3 !== 1);
  const h0 = Math.max(P2A[(ep * 24 + sp) * 2 + parity], P2B[(cp * 24 + sp) * 2 + parity]);
  function dfs(c: number, e: number, s: number, p: number, depth: number, limit: number, lastFace: number, prevFace: number): boolean {
    if (spent(budget)) return false;
    budget.nodes++;
    const h = Math.max(P2A[(e * 24 + s) * 2 + p], P2B[(c * 24 + s) * 2 + p]);
    if (depth + h > limit) return false;
    if (h === 0) return true;
    if (depth === limit) return false;
    for (let oi = 0; oi < order.length; oi++) {
      const m = order[oi];
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      if (face === prevFace && OPP[lastFace] === prevFace) continue;
      path.push(m);
      if (
        dfs(
          CP.trans[c * 10 + oi],
          EP.trans[e * 10 + oi],
          SP.trans[s * 10 + oi],
          flip[oi] ? p ^ 1 : p,
          depth + 1,
          limit,
          face,
          lastFace,
        )
      ) {
        return true;
      }
      path.pop();
      if (spent(budget)) return false;
    }
    return false;
  }
  for (let limit = h0; limit <= maxDepth; limit++) {
    path.length = 0;
    if (dfs(cp, ep, sp, parity, 0, limit, -1, -1)) return path.slice();
    if (spent(budget)) return null;
  }
  return null;
}

// Merges adjacent turns of the same face (U U -> U2, U U' -> gone, and so on),
// which can shave a move off a phase-1 + phase-2 join.
function simplify(moves: number[]): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const top = out.length - 1;
    if (top >= 0 && (out[top] / 3 | 0) === (m / 3 | 0)) {
      // Quarter turns add up: power 0 is 1 quarter, 1 is 2, 2 is 3.
      const total = ((out[top] % 3) + 1 + ((m % 3) + 1)) % 4;
      if (total === 0) out.pop();
      else out[top] = ((m / 3) | 0) * 3 + (total === 1 ? 0 : total === 2 ? 1 : 2);
    } else {
      out.push(m);
    }
  }
  return out;
}

// ------------------------------------------------------------ solving a cube
// Solves one cube (as facelets) with a two-phase search, trying to beat
// maxTotal moves. Returns the best move list found within the node budgets,
// or null. `rng` is a fixed-seed generator, so the attempt order is the same
// on every run.
//
// The shape of the search matters: a shallow phase 1 leaves a long phase 2,
// and a long phase 2 is where the search gets expensive, because the
// phase-2 heuristic (the max of the three coordinate depths) can sit far
// under the true distance. So this collects several phase-1 solutions,
// ranks them by their lower bound (phase-1 length + phase-2 heuristic),
// and spends a capped attempt on each in that order — a single hard state
// cannot eat the whole budget, and the cheap short completions are found
// first.
function solveCube(
  facelets: string[],
  maxTotal: number,
  rng: () => number,
  budget: SearchBudget,
  attemptCap: number,
): number[] | null {
  const c = coordsOf(facelets);
  const h1 = Math.max(SLFL[c.fl * 495 + c.sl], SLTW[c.tw * 495 + c.sl]);
  if (h1 === 0) {
    // Already in G1: only phase 2 is needed.
    const p2 = solvePhase2(c.cp, c.ep, c.sp, parityOfPerm(parseFacelets(facelets).cp), Math.min(14, maxTotal), budget);
    return p2 === null ? null : simplify(p2);
  }
  let best: number[] | null = null;
  // bestLen starts one above maxTotal so that a solution of exactly
  // maxTotal moves is still accepted (the skip test below uses >=).
  let bestLen = maxTotal + 1;
  // Try phase 2 on one phase-1 solution. The end state is found by
  // replaying the phase-1 moves; a solution is kept only if it beats the
  // best total so far.
  function tryPhase2(p1: number[]): void {
    const end = facelets.slice();
    for (const m of p1) turnFacelets(end, m);
    const ec = coordsOf(end);
    const parity = parityOfPerm(parseFacelets(end).cp);
    const h2 = Math.max(P2A[(ec.ep * 24 + ec.sp) * 2 + parity], P2B[(ec.cp * 24 + ec.sp) * 2 + parity]);
    if (p1.length + h2 >= bestLen) return;
    if (spent(budget)) return;
    const remaining = budget.limit - budget.nodes;
    const attempt: SearchBudget = { nodes: 0, limit: Math.min(attemptCap, remaining) };
    const p2 = solvePhase2(ec.cp, ec.ep, ec.sp, parity, bestLen - p1.length, attempt);
    budget.nodes += attempt.nodes;
    if (p2 !== null) {
      const total = simplify(p1.concat(p2));
      if (total.length < bestLen) {
        best = total;
        bestLen = total.length;
      }
    }
  }
  // Phase-1 depth-first search. Unlike collecting a fixed number of
  // solutions first, phase 2 is attempted on EVERY phase-1 solution the
  // moment it is found, in DFS order: a longer phase 1 can end in a state
  // whose phase 2 is much shorter, and the good phase-1 solution is not
  // always among the first few the search meets, so no candidate is
  // discarded before phase 2 has had its say.
  const path: number[] = [];
  function dfsPhase1(t: number, f: number, s: number, depth: number, limit: number, lastFace: number, prevFace: number, order: number[]): void {
    if (spent(budget)) return;
    budget.nodes++;
    const h = Math.max(SLFL[f * 495 + s], SLTW[t * 495 + s]);
    if (depth + h > limit) return;
    if (h === 0) {
      if (depth === limit) tryPhase2(path.slice());
      return;
    }
    if (depth === limit) return;
    for (const m of order) {
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      // A B A with B opposite A is the same cube as A A B, so skip it.
      if (face === prevFace && OPP[lastFace] === prevFace) continue;
      path.push(m);
      dfsPhase1(
        TW.trans[t * 18 + m],
        FL.trans[f * 18 + m],
        SL.trans[s * 18 + m],
        depth + 1,
        limit,
        face,
        lastFace,
        order,
      );
      path.pop();
      if (spent(budget)) return;
    }
  }
  const maxD1 = Math.min(13, maxTotal - 1);
  for (let d1 = h1; d1 <= maxD1; d1++) {
    if (spent(budget)) break;
    // A fresh shuffle per depth spreads the phase-1 solutions the DFS
    // meets across the search tree instead of always taking the same
    // corner of it.
    const order = ALL_MOVES.slice();
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const t = order[i];
      order[i] = order[j];
      order[j] = t;
    }
    path.length = 0;
    dfsPhase1(c.tw, c.fl, c.sl, 0, d1, -1, -1, order);
  }
  return best;
}

// Relabelling the face letters is a whole-cube rotation: the same physical
// cube seen from another side, so the two-phase search (which treats U/D
// specially) finds different lengths. Each entry maps an old face letter to
// the new one; the solution's moves are mapped back with the inverse.
const RELABELS: { fwd: Record<string, string>; back: Record<string, string> }[] = [
  // As-is.
  {
    fwd: { U: 'U', R: 'R', F: 'F', D: 'D', L: 'L', B: 'B' },
    back: { U: 'U', R: 'R', F: 'F', D: 'D', L: 'L', B: 'B' },
  },
  // Tipped forward: the old front face is on top.
  {
    fwd: { U: 'B', R: 'R', F: 'U', D: 'F', L: 'L', B: 'D' },
    back: { U: 'F', R: 'R', F: 'D', D: 'B', L: 'L', B: 'U' },
  },
  // Tipped left: the old right face is on top.
  {
    fwd: { U: 'L', R: 'U', F: 'F', D: 'R', L: 'D', B: 'B' },
    back: { U: 'R', R: 'D', F: 'F', D: 'L', L: 'U', B: 'B' },
  },
];

function relabelFacelets(facelets: string[], map: Record<string, string>): string[] {
  return facelets.map((ch) => map[ch]);
}
function relabelMoves(moves: number[], map: Record<string, string>): number[] {
  return moves.map((m) => {
    const face = FACES.indexOf(map[FACES[(m / 3) | 0]]);
    return face * 3 + (m % 3);
  });
}

/** Inverts a move list (reverse order, each turn undone). */
function invertMoves(moves: number[]): number[] {
  return moves
    .slice()
    .reverse()
    .map((m) => ((m / 3) | 0) * 3 + (m % 3 === 0 ? 2 : m % 3 === 1 ? 1 : 0));
}

// -------------------------------------------------------------------- driver
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Work budgets, in search nodes (never the clock, so two runs agree).
const QUICK_NODES = 6_000_000; // first solution for one cube, all phases
const IMPROVE_NODES = 8_000_000; // extra searching per cube, per round

function main(): void {
  buildTables();
  const rng = mulberry32(0xc0ffee);
  const ids = readdirSync(INPUT_DIR).sort();
  const cubes = new Map<string, string[]>();
  for (const id of ids) {
    const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    cubes.set(id, text.split(''));
  }

  // Quick pass: a valid answer for every cube first, written out at once.
  // The baseline takes the first solution up to 22 moves; we take the first
  // up to 21, which already beats it on most cubes.
  const best = new Map<string, number[]>();
  for (const id of ids) {
    const facelets = cubes.get(id)!;
    const budget: SearchBudget = { nodes: 0, limit: QUICK_NODES };
    let sol = solveCube(facelets, 21, rng, budget, 600_000);
    if (sol === null) {
      // Fall back to a longer first solution rather than no answer at all.
      const b2: SearchBudget = { nodes: 0, limit: QUICK_NODES };
      sol = solveCube(facelets, 22, rng, b2, 600_000);
    }
    if (sol === null) sol = [];
    best.set(id, sol);
    writeSolution(id, sol);
  }

  // Improvement pass: spend the remaining work budget shortening each cube,
  // round by round, in the three orientations and on the inverse cube.
  for (let round = 0; round < 2; round++) {
    for (const id of ids) {
      const facelets = cubes.get(id)!;
      const cur = best.get(id)!;
      const budget: SearchBudget = { nodes: 0, limit: IMPROVE_NODES };
      // If the quick pass found nothing, target 22 (find any solution) rather
      // than 0 (which would make solveCube a no-op).
      let bestLen = cur.length > 0 ? cur.length : 22;
      let bestSol: number[] | null = null;
      // Three orientations.
      for (const rel of RELABELS) {
        if (spent(budget)) break;
        const relabelled = relabelFacelets(facelets, rel.fwd);
        const sol = solveCube(relabelled, bestLen, rng, budget, 1_000_000);
        if (sol !== null && sol.length < bestLen) {
          bestSol = relabelMoves(sol, rel.back);
          bestLen = bestSol.length;
        }
      }
      // The inverse cube: solving it and inverting the answer also solves
      // the original, sometimes shorter.
      if (!spent(budget)) {
        const inv = cubieToFacelets(invertCubie(parseFacelets(facelets))).split('');
        const sol = solveCube(inv, bestLen, rng, budget, 1_000_000);
        if (sol !== null) {
          const back = invertMoves(sol);
          if (back.length < bestLen) {
            bestSol = back;
            bestLen = back.length;
          }
        }
      }
      if (bestSol !== null) {
        best.set(id, bestSol);
        writeSolution(id, bestSol);
      }
    }
  }
}

function writeSolution(id: string, moves: number[]): void {
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}

// Run when executed directly (node main.ts); importable for tests without
// running the solver.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}

export { turnFacelets, parseFacelets, cubieToFacelets, invertCubie, coordsOf, moveName, SOLVED, FACE_CYCLES, buildTables, collectPhase1, solvePhase2, solveCube, parityOfPerm, SLFL, SLTW, P2A, P2B };
export function getTables(): { TW: Table; FL: Table; SL: Table; CP: Table; EP: Table; SP: Table } {
  return { TW, FL, SL, CP, EP, SP };
}
