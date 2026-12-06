// Rubik's Cube solver for make.fun — rubiks-cube-solver-01-run-20261206.
//
// Herbert Kociemba's two-phase algorithm, implemented here from scratch:
//   Phase 1 drives the cube into the subgroup <U, D, R2, F2, L2, B2>
//   (corners and edges oriented, E-slice edges in the middle layer),
//   guided by a combined (twist, flip) pruning table plus a slice table.
//   Phase 2 solves inside the subgroup, guided by pruning tables over
//   corner permutation, U/D edge permutation and E-slice edge permutation.
// All tables are built once at startup by breadth-first search from the
// solved state. The search counts nodes, never the wall clock, so two runs
// on the same set answer byte for byte the same. Each cube is also solved
// from its inverse state (the inverse of that solution solves the cube),
// and the shorter of the two is kept.
//
// Usage (kit): MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
// Grading: node /bot/main.ts reads /input/<id>/cube.txt, writes
// /output/<id>/solution.txt. Only the output directory is written to.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces in Kociemba order. A move number is face * 3 + power, power 0 a
// clockwise quarter turn, 1 a half turn, 2 a counter-clockwise quarter turn.
const FACES = 'URFDLB';
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The six clockwise quarter turns as cubie permutations and orientation
// deltas. Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB (0..7); edges UR,
// UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR (0..11). These are the
// definition of what a face turn means (Kociemba's cubie model, as used by
// the kit's checker): new[to] takes the cubie from old[m.cp[to]], with the
// orientation delta m.co[to] / m.eo[to] added.
const BASIC: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Facelet indices (0-based) of each corner and edge position, Kociemba order.
const CORNER_FACELET: number[][] = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET: number[][] = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface CubeState { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

function solvedCube(): CubeState {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

function cloneCube(c: CubeState): CubeState {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Applies one clockwise quarter turn of `face` to the state, in place.
function applyBasic(c: CubeState, face: number): void {
  const m = BASIC[face];
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) { const from = m.cp[to]; cp[to] = c.cp[from]; co[to] = (c.co[from] + m.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const from = m.ep[to]; ep[to] = c.ep[from]; eo[to] = (c.eo[from] + m.eo[to]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

// Applies move number m (face * 3 + power) to the state, in place.
function applyMove(c: CubeState, m: number): void {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasic(c, face);
}

function applyMoves(c: CubeState, moves: number[]): void {
  for (const m of moves) applyMove(c, m);
}

function isSolved(c: CubeState): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// The inverse cube: solving it with moves M solves this cube with M inverted.
function inverseCube(c: CubeState): CubeState {
  const inv = solvedCube();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}

// The facelet string of a cubie state (round-trip check for parsing).
function toFacelets(c: CubeState): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// Parses a 54-letter Kociemba facelet string, or null when it names no cube.
function parseFacelets(s: string): CubeState | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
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
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// Inverts a move list: reverse order, each move inverted (quarter <->
// counter-quarter, half turn stays).
function invertMoves(moves: number[]): number[] {
  const out: number[] = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i];
    const p = m % 3;
    out.push(((m / 3) | 0) * 3 + (p === 1 ? 1 : p === 0 ? 2 : 0));
  }
  return out;
}

// Merges adjacent same-face moves at the junction of two move lists
// (a quarter + a quarter = a half, a quarter + a counter-quarter cancels).
function mergeMoves(a: number[], b: number[]): number[] {
  const out = a.slice();
  for (const m of b) {
    const last = out[out.length - 1];
    if (last !== undefined && ((last / 3) | 0) === ((m / 3) | 0)) {
      const sum = (((last % 3) + 1) + ((m % 3) + 1)) % 4;
      out.pop();
      if (sum === 1) out.push(((m / 3) | 0) * 3 + 0);
      else if (sum === 2) out.push(((m / 3) | 0) * 3 + 1);
      else if (sum === 3) out.push(((m / 3) | 0) * 3 + 2);
    } else {
      out.push(m);
    }
  }
  return out;
}

// ---------------------------------------------------------------- coordinates
// Phase 1: twist (3^7 = 2187), flip (2^11 = 2048), slice (C(12,4) = 495).
// Phase 2: corner permutation (8! = 40320), U/D edge permutation (8!),
// E-slice edge permutation (4! = 24).
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const Cnk: number[][] = [];
for (let n = 0; n <= 12; n++) {
  Cnk.push([]);
  for (let k = 0; k <= 12; k++) Cnk[n][k] = k < 0 || k > n ? 0 : k === 0 || k === n ? 1 : Cnk[n - 1][k - 1] + Cnk[n - 1][k];
}

function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}

function untwist(t: number): number[] {
  const co = new Array<number>(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}

function unflip(f: number): number[] {
  const eo = new Array<number>(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; sum += eo[i]; f = (f / 2) | 0; }
  eo[11] = sum % 2;
  return eo;
}

// Slice coordinate: the positions of the four E-slice edges (FR, FL, BL,
// BR, numbers 8..11) among the 12 edge positions, ranked combinadically
// and complemented so the solved cube (slice edges in the slice) is 0:
// rank = 494 - (C(p0,1) + C(p1,2) + C(p2,3) + C(p3,4)) for p0<p1<p2<p3.
function sliceOf(ep: number[]): number {
  let s = 0;
  let k = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) { s += Cnk[i][k + 1]; k++; }
  }
  return 494 - s;
}

function unslice(s: number): number[] {
  const pos = [0, 0, 0, 0];
  let r = 494 - s;
  for (let j = 3; j >= 0; j--) {
    let p = j;
    while (Cnk[p + 1][j + 1] <= r) p++;
    pos[j] = p;
    r -= Cnk[p][j + 1];
  }
  return pos;
}

// Factorial number system (Lehmer code) for a permutation of 0..n-1.
function permIndex(arr: number[]): number {
  let idx = 0;
  const n = arr.length;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) c++;
    idx = idx * (n - i) + c;
  }
  return idx;
}

function unpermute(idx: number, n: number): number[] {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const arr: number[] = [];
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (idx / f) | 0;
    idx %= f;
    arr.push(avail.splice(c, 1)[0]);
  }
  return arr;
}

function cornerPermOf(cp: number[]): number { return permIndex(cp); }
function udEdgePermOf(ep: number[]): number { return permIndex(ep.slice(0, 8)); }
function eEdgePermOf(ep: number[]): number { return permIndex(ep.slice(8, 12).map((x) => x - 8)); }

// ---------------------------------------------------------------- move tables
// Each table is a flat [state * nMoves + move] array of next states,
// built once by applying moves to representative cubie states.
let twistMove: Uint16Array;
let flipMove: Uint16Array;
let sliceMove: Uint16Array;
let cornerPermMove: Uint16Array;
let udEdgeMove: Uint16Array;
let eEdgeMove: Uint16Array;

function buildMoveTables(): void {
  twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    for (let m = 0; m < 18; m++) {
      const c = solvedCube();
      c.co = untwist(t);
      applyMove(c, m);
      twistMove[t * 18 + m] = twistOf(c.co);
    }
  }
  flipMove = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    for (let m = 0; m < 18; m++) {
      const c = solvedCube();
      c.eo = unflip(f);
      applyMove(c, m);
      flipMove[f * 18 + m] = flipOf(c.eo);
    }
  }
  sliceMove = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const pos = unslice(s);
    for (let m = 0; m < 18; m++) {
      const c = solvedCube();
      const inSlice = new Set(pos);
      let sliceEdge = 8;
      let otherEdge = 0;
      for (let i = 0; i < 12; i++) c.ep[i] = inSlice.has(i) ? sliceEdge++ : otherEdge++;
      applyMove(c, m);
      sliceMove[s * 18 + m] = sliceOf(c.ep);
    }
  }
  // Phase 2 moves only: U, U2, U', D, D2, D', R2, L2, F2, B2.
  const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
  cornerPermMove = new Uint16Array(40320 * 10);
  for (let p = 0; p < 40320; p++) {
    for (let k = 0; k < 10; k++) {
      const c = solvedCube();
      c.cp = unpermute(p, 8);
      applyMove(c, P2[k]);
      cornerPermMove[p * 10 + k] = cornerPermOf(c.cp);
    }
  }
  udEdgeMove = new Uint16Array(40320 * 10);
  for (let p = 0; p < 40320; p++) {
    for (let k = 0; k < 10; k++) {
      const c = solvedCube();
      const perm = unpermute(p, 8);
      for (let i = 0; i < 8; i++) c.ep[i] = perm[i];
      applyMove(c, P2[k]);
      udEdgeMove[p * 10 + k] = udEdgePermOf(c.ep);
    }
  }
  eEdgeMove = new Uint16Array(24 * 10);
  for (let p = 0; p < 24; p++) {
    for (let k = 0; k < 10; k++) {
      const c = solvedCube();
      const perm = unpermute(p, 4);
      for (let i = 0; i < 4; i++) c.ep[8 + i] = perm[i] + 8;
      applyMove(c, P2[k]);
      eEdgeMove[p * 10 + k] = eEdgePermOf(c.ep);
    }
  }
}

// ---------------------------------------------------------------- pruning tables
// Breadth-first distances from the solved state. A table entry is the
// minimum moves to solve that coordinate alone, hence an admissible
// heuristic for the full search.
let twistFlipPrune: Uint8Array;
let slicePrune: Uint8Array;
let cornerPrune: Uint8Array;
let udEdgePrune: Uint8Array;
let eEdgePrune: Uint8Array;

function bfsPrune(moveTable: Uint16Array, nStates: number, nMoves: number): Uint8Array {
  const dist = new Uint8Array(nStates).fill(255);
  const queue = new Int32Array(nStates);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    const base = s * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveTable[base + m];
      if (dist[ns] === 255) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}

// Combined (twist, flip) table: 2187 * 2048 states, expanded with the
// twist and flip move tables instead of a stored combined table.
function bfsTwistFlip(): Uint8Array {
  const nStates = 2187 * 2048;
  const dist = new Uint8Array(nStates).fill(255);
  const queue = new Int32Array(nStates);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    const t = (s / 2048) | 0;
    const f = s % 2048;
    const tBase = t * 18;
    const fBase = f * 18;
    for (let m = 0; m < 18; m++) {
      const ns = twistMove[tBase + m] * 2048 + flipMove[fBase + m];
      if (dist[ns] === 255) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}

// Combined two-coordinate table: state = a * nB + b, expanded with the two
// move tables. Captures the interaction between the coordinates, so the
// distance is a much tighter lower bound than either coordinate alone.
function bfsCombined(moveA: Uint16Array, nA: number, moveB: Uint16Array, nB: number, nMoves: number): Uint8Array {
  const nStates = nA * nB;
  const dist = new Uint8Array(nStates).fill(255);
  const queue = new Int32Array(nStates);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    const a = (s / nB) | 0;
    const b = s % nB;
    const aBase = a * nMoves;
    const bBase = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[aBase + m] * nB + moveB[bBase + m];
      if (dist[ns] === 255) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}

// Combined pruning tables (see bfsCombined).
let twistSlicePrune: Uint8Array;
let flipSlicePrune: Uint8Array;
let cornerEPrune: Uint8Array;
let udEPrune: Uint8Array;

function initTables(): void {
  buildMoveTables();
  twistFlipPrune = bfsTwistFlip();
  twistSlicePrune = bfsCombined(twistMove, 2187, sliceMove, 495, 18);
  flipSlicePrune = bfsCombined(flipMove, 2048, sliceMove, 495, 18);
  slicePrune = bfsPrune(sliceMove, 495, 18);
  cornerEPrune = bfsCombined(cornerPermMove, 40320, eEdgeMove, 24, 10);
  udEPrune = bfsCombined(udEdgeMove, 40320, eEdgeMove, 24, 10);
  cornerPrune = bfsPrune(cornerPermMove, 40320, 10);
  udEdgePrune = bfsPrune(udEdgeMove, 40320, 10);
  eEdgePrune = bfsPrune(eEdgeMove, 24, 10);
}

// ---------------------------------------------------------------- search
// Opposite faces: U<->D, R<->L, F<->B.
const OPP = [3, 4, 5, 0, 1, 2];
// Phase 2 moves: U, U2, U', D, D2, D', R2, L2, F2, B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// Node budgets (deterministic: the search counts nodes, never the clock).
// A phase-1 solution on its own is rarely short in phase 2, so the driver
// enumerates tens of thousands of phase-1 solutions (several move orders,
// depths 10-12, both the cube and its inverse) and runs phase 2 on the
// most promising few hundred. All budgets are node counts, so two runs on
// the same set answer byte for byte the same.
const TARGET_LEN = 18;
const ENUM_PASSES = 8;
const ENUM_COLLECT = 2000;
const ENUM_NODES_PER_CALL = 5000000;
const ENUM_NODES_PER_CUBE = 30000000;
const P2_NODES_PER_TRY = 50000;
const P2_NODES_PER_CUBE = 10000000;
const P2_TRIES_PER_CUBE = 1500;

let nodesLeft = 0;
let searchAborted = false;

function phase1Heuristic(twist: number, flip: number, slice: number): number {
  let h = twistFlipPrune[twist * 2048 + flip];
  const ts = twistSlicePrune[twist * 495 + slice];
  if (ts > h) h = ts;
  const fs = flipSlicePrune[flip * 495 + slice];
  if (fs > h) h = fs;
  return h;
}

function phase2Heuristic(cp: number, ue: number, ee: number): number {
  const a = cornerEPrune[cp * 24 + ee];
  const b = udEPrune[ue * 24 + ee];
  return a > b ? a : b;
}

// Depth-first phase-1 search to exactly `depth` moves, collecting up to
// `collect` solutions that land in the subgroup. Moves are tried in
// `order`, so different passes enumerate different solutions first.
// Skips a move on the same face as the previous one, and skips the second
// of two commuting opposite faces when it would only duplicate the
// reverse order.
function dfs1(twist: number, flip: number, slice: number, depth: number, prevFace: number, path: number[], sols: number[][], collect: number, order: number[]): void {
  if (searchAborted) return;
  if (--nodesLeft < 0) { searchAborted = true; return; }
  if (phase1Heuristic(twist, flip, slice) > depth) return;
  if (depth === 0) {
    if (twist === 0 && flip === 0 && slice === 0) sols.push(path.slice());
    return;
  }
  for (let oi = 0; oi < 18; oi++) {
    const m = order[oi];
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && OPP[f] === prevFace && f < prevFace) continue;
    path.push(m);
    dfs1(twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m], depth - 1, f, path, sols, collect, order);
    path.pop();
    if (sols.length >= collect || searchAborted) return;
  }
}

// Depth-first phase-2 search to exactly `depth` moves. Returns true when a
// solution was found (path holds it).
function dfs2(cp: number, ue: number, ee: number, depth: number, prevFace: number, path: number[]): boolean {
  if (searchAborted) return false;
  if (--nodesLeft < 0) { searchAborted = true; return false; }
  if (phase2Heuristic(cp, ue, ee) > depth) return false;
  if (depth === 0) return cp === 0 && ue === 0 && ee === 0;
  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k];
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && OPP[f] === prevFace && f < prevFace) continue;
    path.push(m);
    if (dfs2(cornerPermMove[cp * 10 + k], udEdgeMove[ue * 10 + k], eEdgeMove[ee * 10 + k], depth - 1, f, path)) return true;
    path.pop();
    if (searchAborted) return false;
  }
  return false;
}

// Shortest phase-2 solution of at most `limit` moves, or null. Each
// iterative-deepening level gets its own node budget (a level that runs
// out is abandoned, not charged against the next level). The nodes spent
// by the call are reported in lastPhase2Nodes for the driver's budget.
let lastPhase2Nodes = 0;

function searchPhase2(cp: number, ue: number, ee: number, limit: number, budget: number): number[] | null {
  const h = phase2Heuristic(cp, ue, ee);
  if (h > limit) { lastPhase2Nodes = 0; return null; }
  let used = 0;
  for (let d = h; d <= limit; d++) {
    nodesLeft = budget;
    searchAborted = false;
    const path: number[] = [];
    if (dfs2(cp, ue, ee, d, -1, path)) {
      lastPhase2Nodes = used + (budget - (nodesLeft < 0 ? 0 : nodesLeft));
      return path;
    }
    used += budget - (nodesLeft < 0 ? 0 : nodesLeft);
    if (searchAborted) { lastPhase2Nodes = used; return null; }
  }
  lastPhase2Nodes = used;
  return null;
}

// A deterministic move order for one enumeration pass: a rotation of the
// move list, so each pass enumerates different phase-1 solutions first.
function moveOrder(pass: number): number[] {
  const order: number[] = [];
  for (let i = 0; i < 18; i++) order.push((i * 5 + pass * 7) % 18);
  return order;
}

// ---------------------------------------------------------------- driver
// Solves one cube with the two-phase search over many phase-1 solutions.
// Tries the cube and its inverse, keeps the shorter solution. The search
// first enumerates phase-1 solutions into one pool (several move orders,
// depths 10-12, both the cube and its inverse), then runs phase 2 on the
// pool's most promising entries first, so no try is spent on a mediocre
// candidate while a better one is still unenumerated. Returns null only
// when no solution was found within budget (the caller then writes an
// empty, valid answer rather than failing the run).
function solveCube(cube: CubeState): number[] | null {
  let best: number[] | null = null;
  let bestLen = 99;
  let enumLeft = ENUM_NODES_PER_CUBE;
  let p2Left = P2_NODES_PER_CUBE;
  let triesLeft = P2_TRIES_PER_CUBE;
  const pool: { h: number; p1: number[]; inverted: boolean }[] = [];
  const orientations: { cube: CubeState; inverted: boolean }[] = [
    { cube, inverted: false },
    { cube: inverseCube(cube), inverted: true },
  ];
  for (const o of orientations) {
    const c = o.cube;
    const tw = twistOf(c.co);
    const fl = flipOf(c.eo);
    const sl = sliceOf(c.ep);
    const d1min = phase1Heuristic(tw, fl, sl);
    // Deduplication is per orientation: the same move list applied to the
    // inverse cube is a different candidate.
    const seen = new Set<string>();
    for (let pass = 0; pass < ENUM_PASSES && enumLeft > 0; pass++) {
      const order = moveOrder(pass);
      for (let d1 = d1min; d1 <= 12 && enumLeft > 0; d1++) {
        const sols: number[][] = [];
        const cap = enumLeft < ENUM_NODES_PER_CALL ? enumLeft : ENUM_NODES_PER_CALL;
        nodesLeft = cap;
        searchAborted = false;
        dfs1(tw, fl, sl, d1, -1, [], sols, ENUM_COLLECT, order);
        enumLeft -= cap - (nodesLeft < 0 ? 0 : nodesLeft);
        for (const p1 of sols) {
          const key = p1.join(',');
          if (seen.has(key)) continue;
          seen.add(key);
          const mid = cloneCube(c);
          applyMoves(mid, p1);
          const h = phase2Heuristic(cornerPermOf(mid.cp), udEdgePermOf(mid.ep), eEdgePermOf(mid.ep));
          pool.push({ h, p1, inverted: o.inverted });
        }
      }
    }
  }
  pool.sort((a, b) => (a.h + a.p1.length) - (b.h + b.p1.length));
  for (const cand of pool) {
    if (bestLen <= TARGET_LEN || triesLeft <= 0 || p2Left <= 0) break;
    const p1 = cand.p1;
    if (p1.length + cand.h >= bestLen) continue;
    const limit = bestLen === 99 ? 22 - p1.length : bestLen - p1.length - 1;
    if (limit < cand.h) continue;
    const c = cand.inverted ? inverseCube(cube) : cube;
    const mid = cloneCube(c);
    applyMoves(mid, p1);
    const p2 = searchPhase2(cornerPermOf(mid.cp), udEdgePermOf(mid.ep), eEdgePermOf(mid.ep), limit, P2_NODES_PER_TRY);
    p2Left -= lastPhase2Nodes;
    triesLeft--;
    if (p2 === null) continue;
    const merged = mergeMoves(p1, p2);
    const moves = cand.inverted ? invertMoves(merged) : merged;
    const check = cloneCube(cube);
    applyMoves(check, moves);
    if (!isSolved(check)) continue;
    if (moves.length < bestLen) {
      best = moves;
      bestLen = moves.length;
    }
  }
  if (best === null) {
    // Emergency pass: one move order, depths to 13, larger budgets.
    for (const o of orientations) {
      const c = o.cube;
      const tw = twistOf(c.co);
      const fl = flipOf(c.eo);
      const sl = sliceOf(c.ep);
      const d1min = phase1Heuristic(tw, fl, sl);
      const sols: number[][] = [];
      nodesLeft = 10000000;
      searchAborted = false;
      const order: number[] = [];
      for (let i = 0; i < 18; i++) order.push(i);
      for (let d1 = d1min; d1 <= 13; d1++) {
        dfs1(tw, fl, sl, d1, -1, [], sols, 8, order);
        if (sols.length > 0) break;
      }
      for (const p1 of sols) {
        const mid = cloneCube(c);
        applyMoves(mid, p1);
        const p2 = searchPhase2(cornerPermOf(mid.cp), udEdgePermOf(mid.ep), eEdgePermOf(mid.ep), 22 - p1.length, 2000000);
        if (p2 === null) continue;
        const merged = mergeMoves(p1, p2);
        const moves = o.inverted ? invertMoves(merged) : merged;
        const check = cloneCube(cube);
        applyMoves(check, moves);
        if (isSolved(check)) {
          best = moves;
          break;
        }
      }
      if (best !== null) break;
    }
  }
  return best;
}

// ---------------------------------------------------------------- main
const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
for (const id of readdirSync(IN_DIR).sort()) {
  let solution: number[] = [];
  try {
    const facelets = readFileSync(join(IN_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = parseFacelets(facelets);
    if (cube !== null) {
      const found = solveCube(cube);
      if (found !== null) solution = found;
    }
  } catch {
    solution = [];
  }
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  writeFileSync(join(OUT_DIR, id, 'solution.txt'), solution.map(moveName).join(' ') + '\n');
}
