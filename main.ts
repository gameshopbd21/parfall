// Parfall — a deterministic two-phase Rubik's Cube solver that hunts par.
//
// Idea: the scrambles are 16-18 moves and par sits two moves under the
// scramble, so a first Kociemba solution (~21 moves) leaves most of the
// points on the table. Parfall instead spends a fixed node budget (never
// the clock, so two runs agree byte for byte) enumerating phase-1 entries
// into the <U,D,R2,F2,L2,B2> subgroup at ever greater depths, finishing
// phase 2 under a shrinking total bound with the help of a
// meet-in-the-middle table of subgroup states near solved. It repeats the
// hunt on the inverse cube and under the two other choices of up/down
// axis, keeping the shortest solution any view finds.
//
// The cubie model is derived geometrically: corner/edge positions and face
// turns are 3-D vectors, and every coordinate move table and pruning table
// below is generated from those vectors at startup. Nothing is loaded
// from disk besides the input cubes; there are no lookup-table files.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- geometry
const FACES = 'URFDLB';
// Outward normal of each face, in U R F D L B order.
const NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
// Direction of increasing column / row when a face is pictured from outside
// (U pictured with F at the bottom, D with F at the top, side faces U up).
const RIGHT = [[1, 0, 0], [0, 0, -1], [1, 0, 0], [1, 0, 0], [0, 0, 1], [-1, 0, 0]];
const DOWN = [[0, 0, 1], [0, -1, 0], [0, -1, 0], [0, 0, -1], [0, -1, 0], [0, -1, 0]];

// Corner and edge positions, named by their faces; the first face of each
// name is the primary (U/D for corners and UD edges, F/B for slice edges).
const CORNERS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGES = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const posOf = (name) => {
  const p = [0, 0, 0];
  for (const ch of name) { const n = NORMAL[FACES.indexOf(ch)]; p[0] += n[0]; p[1] += n[1]; p[2] += n[2]; }
  return p;
};
const cornerPos = CORNERS.map(posOf);
const edgePos = EDGES.map(posOf);

// Facelet index of the sticker at cubie position p facing direction d.
const faceletAt = new Map();
const stickerPos = new Array(54), stickerNormal = new Array(54);
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const p = [0, 1, 2].map((a) => NORMAL[f][a] + RIGHT[f][a] * (c - 1) + DOWN[f][a] * (r - 1));
    faceletAt.set(p.join(',') + '|' + NORMAL[f].join(','), f * 9 + r * 3 + c);
    stickerPos[f * 9 + r * 3 + c] = p;
    stickerNormal[f * 9 + r * 3 + c] = NORMAL[f];
  }
}
const stickersOf = (names, positions) => names.map((name, i) =>
  [...name].map((ch) => faceletAt.get(positions[i].join(',') + '|' + NORMAL[FACES.indexOf(ch)].join(','))));
const cornerStickers = stickersOf(CORNERS, cornerPos);
const edgeStickers = stickersOf(EDGES, edgePos);

// Parse a 54-letter facelet string into cubie permutation/orientation.
function parseCube(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const col = cornerStickers[i].map((j) => s[j]);
    let ori = 0;
    while (ori < 3 && col[ori] !== 'U' && col[ori] !== 'D') ori++;
    const name = col[ori] + col[(ori + 1) % 3] + col[(ori + 2) % 3];
    cp[i] = CORNERS.indexOf(name); co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[edgeStickers[i][0]], b = s[edgeStickers[i][1]];
    const j = EDGES.indexOf(a + b);
    if (j >= 0) { ep[i] = j; eo[i] = 0; } else { ep[i] = EDGES.indexOf(b + a); eo[i] = 1; }
  }
  return { cp, co, ep, eo };
}

// A clockwise quarter turn of face f, as a cubie move: newCp[i] = oldCp[cp[i]]
// and orientations gain co[i] / eo[i]. Rotating a vector v by -90 degrees
// about the face normal n (clockwise seen from outside) is n*(n.v) - n x v.
function quarterTurn(f) {
  const n = NORMAL[f];
  const rot = (v) => {
    const d = n[0] * v[0] + n[1] * v[1] + n[2] * v[2];
    return [
      n[0] * d - (n[1] * v[2] - n[2] * v[1]),
      n[1] * d - (n[2] * v[0] - n[0] * v[2]),
      n[2] * d - (n[0] * v[1] - n[1] * v[0]),
    ];
  };
  const inLayer = (p) => p[0] * n[0] + p[1] * n[1] + p[2] * n[2] === 1;
  const build = (names, positions) => {
    const perm = [], ori = [];
    for (let i = 0; i < names.length; i++) {
      let src = i;
      for (let j = 0; j < names.length; j++) {
        const q = inLayer(positions[j]) ? rot(positions[j]) : positions[j];
        if (q[0] === positions[i][0] && q[1] === positions[i][1] && q[2] === positions[i][2]) { src = j; break; }
      }
      perm.push(src);
      const primary = NORMAL[FACES.indexOf(names[src][0])];
      const turned = inLayer(positions[src]) ? rot(primary) : primary;
      let o = 0;
      while (o < names[i].length) {
        const d = NORMAL[FACES.indexOf(names[i][o])];
        if (d[0] === turned[0] && d[1] === turned[1] && d[2] === turned[2]) break;
        o++;
      }
      ori.push(o);
    }
    return { perm, ori };
  };
  const c = build(CORNERS, cornerPos), e = build(EDGES, edgePos);
  return { cp: c.perm, co: c.ori, ep: e.perm, eo: e.ori };
}
const QUARTER = [0, 1, 2, 3, 4, 5].map(quarterTurn);

// The 18 moves, face * 3 + power (0 quarter, 1 half, 2 counter-quarter),
// each as a cubie move composed from the quarter turns.
function compose(a, b) { // apply a, then b
  const cp = [], co = [], ep = [], eo = [];
  for (let i = 0; i < 8; i++) { cp.push(a.cp[b.cp[i]]); co.push((a.co[b.cp[i]] + b.co[i]) % 3); }
  for (let i = 0; i < 12; i++) { ep.push(a.ep[b.ep[i]]); eo.push((a.eo[b.ep[i]] + b.eo[i]) & 1); }
  return { cp, co, ep, eo };
}
const IDENTITY = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) };
const MOVE = [];
for (let f = 0; f < 6; f++) {
  let cur = IDENTITY;
  for (let p = 0; p < 3; p++) { cur = compose(cur, QUARTER[f]); MOVE.push(cur); }
}
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U U2 U' D D2 D' R2 F2 L2 B2

// ------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n < 13; n++) { BINOM.push(new Array(13).fill(0)); BINOM[n][0] = BINOM[n][n] = 1; for (let k = 1; k < n; k++) BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k]; }
const POP = new Uint8Array(256);
for (let i = 1; i < 256; i++) POP[i] = POP[i >> 1] + (i & 1);

const twistOf = (co) => { let t = 0; for (let i = 6; i >= 0; i--) t = t * 3 + co[i]; return t; };
const flipOf = (eo) => { let t = 0; for (let i = 10; i >= 0; i--) t = t * 2 + eo[i]; return t; };
// Positions of the four slice edges (8..11), as a combination rank flipped
// so the solved slice (positions 8,9,10,11) is coordinate 0.
function sliceOf(ep) {
  let rank = 0, seen = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { seen++; rank += BINOM[i][seen]; }
  return 494 - rank;
}
function permRank(p, n) {
  let rank = 0, mask = 0;
  for (let i = 0; i < n; i++) { rank += POP[(~mask) & ((1 << p[i]) - 1)] * FACT[n - 1 - i]; mask |= 1 << p[i]; }
  return rank;
}
function permUnrank(rank, n) {
  const left = Array.from({ length: n }, (_, i) => i), p = [];
  for (let i = n - 1; i >= 0; i--) { const j = (rank / FACT[i]) | 0; rank -= j * FACT[i]; p.push(left.splice(j, 1)[0]); }
  return p;
}
const cornerPermOf = (cp) => permRank(cp, 8);
const udEdgePermOf = (ep) => permRank(ep.slice(0, 8), 8);
const slicePermOf = (ep) => permRank(ep.slice(8).map((e) => e - 8), 4);

// ------------------------------------------------------- generated tables
// Move table for a coordinate: table[coord * 18 + move]. Phase-2-only
// coordinates fill only the phase-2 columns; the rest are never read.
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const twistMove = new Uint16Array(2187 * 18);
for (let c = 0; c < 2187; c++) {
  const co = new Array(8); let x = c, sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = x % 3; sum += co[i]; x = (x / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  for (let m = 0; m < 18; m++) {
    const mv = MOVE[m]; let t = 0;
    for (let i = 0; i < 7; i++) t += ((co[mv.cp[i]] + mv.co[i]) % 3) * POW3[i];
    twistMove[c * 18 + m] = t;
  }
}
const flipMove = new Uint16Array(2048 * 18);
for (let c = 0; c < 2048; c++) {
  const eo = new Array(12); let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = (c >> i) & 1; sum += eo[i]; }
  eo[11] = sum & 1;
  for (let m = 0; m < 18; m++) {
    const mv = MOVE[m]; let t = 0;
    for (let i = 0; i < 11; i++) t += ((eo[mv.ep[i]] + mv.eo[i]) & 1) << i;
    flipMove[c * 18 + m] = t;
  }
}
const sliceMove = new Uint16Array(495 * 18);
for (let c = 0; c < 495; c++) {
  let rank = 494 - c; const chosen = new Set();
  for (let k = 4; k >= 1; k--) { let p = k - 1; while (BINOM[p + 1][k] <= rank) p++; chosen.add(p); rank -= BINOM[p][k]; }
  const ep = new Array(12); let slice = 8, other = 0;
  for (let i = 0; i < 12; i++) ep[i] = chosen.has(i) ? slice++ : other++;
  for (let m = 0; m < 18; m++) {
    const mv = MOVE[m]; const nep = new Array(12);
    for (let i = 0; i < 12; i++) nep[i] = ep[mv.ep[i]];
    sliceMove[c * 18 + m] = sliceOf(nep);
  }
}
const cornerMove = new Uint16Array(40320 * 18);
const udEdgeMove = new Uint16Array(40320 * 18);
for (let c = 0; c < 40320; c++) {
  const p = permUnrank(c, 8);
  const ep = p.concat([8, 9, 10, 11]);
  for (let m = 0; m < 18; m++) cornerMove[c * 18 + m] = permRank(MOVE[m].cp.map((j) => p[j]), 8);
  for (const m of PHASE2_MOVES) {
    udEdgeMove[c * 18 + m] = permRank(MOVE[m].ep.slice(0, 8).map((j) => ep[j]), 8);
  }
}
const slicePermMove = new Uint16Array(24 * 18);
for (let c = 0; c < 24; c++) {
  const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(permUnrank(c, 4).map((e) => e + 8));
  for (const m of PHASE2_MOVES) {
    const mv = MOVE[m];
    slicePermMove[c * 18 + m] = permRank(mv.ep.slice(8).map((j) => ep[j] - 8), 4);
  }
}

// Breadth-first pruning table over a pair of coordinates, goal (0, 0).
function pruning(sizeA, moveA, sizeB, moveB, moves) {
  const dist = new Uint8Array(sizeA * sizeB).fill(255);
  const queue = new Int32Array(sizeA * sizeB);
  dist[0] = 0;
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++], d = dist[idx] + 1;
    const a = (idx / sizeB) | 0, b = idx - a * sizeB;
    for (const m of moves) {
      const nidx = moveA[a * 18 + m] * sizeB + moveB[b * 18 + m];
      if (dist[nidx] === 255) { dist[nidx] = d; queue[tail++] = nidx; }
    }
  }
  return dist;
}
const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
const pruneTwist = pruning(2187, twistMove, 495, sliceMove, ALL_MOVES);
const pruneFlip = pruning(2048, flipMove, 495, sliceMove, ALL_MOVES);
// Exact corner-permutation distance under all moves: a lower bound on the
// total remaining solution length at any phase-1 node.
const pruneCornerPerm = pruning(40320, cornerMove, 1, new Uint16Array(18), ALL_MOVES);
const pruneCorner = pruning(40320, cornerMove, 24, slicePermMove, PHASE2_MOVES);
const pruneEdge = pruning(40320, udEdgeMove, 24, slicePermMove, PHASE2_MOVES);

// Meet-in-the-middle table for phase 2: every subgroup state within
// MEET_DEPTH moves of solved, mapped to a shortest solving sequence
// (packed base-18, first move least significant, times 8 plus its length).
// A phase-2 search then only walks down to where this table can finish
// the job, instead of proving bounds leaf by leaf.
const MEET_DEPTH = 7;
const meet = new Map();
{
  const cap = 3000000;
  const cps = new Int32Array(cap), eps = new Int32Array(cap), sps = new Uint8Array(cap);
  const packs = new Int32Array(cap), deps = new Uint8Array(cap);
  let tail = 0;
  meet.set(0, 0); tail = 1;
  for (let head = 0; head < tail; head++) {
    const d = deps[head];
    if (d === MEET_DEPTH) continue;
    const cp = cps[head], ep = eps[head], sp = sps[head];
    for (const m of PHASE2_MOVES) {
      const ncp = cornerMove[cp * 18 + m], nep = udEdgeMove[ep * 18 + m], nsp = slicePermMove[sp * 18 + m];
      const key = (ncp * 40320 + nep) * 24 + nsp;
      if (meet.has(key)) continue;
      const inv = ((m / 3) | 0) * 3 + (2 - (m % 3));
      const pack = inv + 18 * packs[head];
      meet.set(key, pack * 8 + d + 1);
      cps[tail] = ncp; eps[tail] = nep; sps[tail] = nsp; packs[tail] = pack; deps[tail] = d + 1; tail++;
    }
  }
}

// ------------------------------------------------------------------ search
// Move order: axes interleaved, half turns first within a face. For each
// previous face, the moves that may follow it: no repeat of a face, and
// opposite faces only in one order (they commute, so the other order
// reaches the same cube at the same length and needs no separate search).
// Index 6 is "no previous move".
const PHASE1_ORDER = [];
for (const f of [0, 1, 2, 3, 4, 5]) for (const p of [0, 1, 2]) PHASE1_ORDER.push(f * 3 + p);
const PHASE2_ORDER = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const allowedAfter = (order) => Array.from({ length: 7 }, (_, prev) =>
  order.filter((m) => { const f = (m / 3) | 0; return prev === 6 || (f !== prev && !(f % 3 === prev % 3 && f > prev)); }));
const PHASE1_ALLOWED = allowedAfter(PHASE1_ORDER);
const PHASE2_ALLOWED = allowedAfter(PHASE2_ORDER);

// One view of one cube: enumerate phase 1 by increasing depth, solve
// phase 2 for each entry, keep anything shorter than `cap`. Stops after
// `budget` search nodes once a solution is in hand (globally, if `have`).
function hunt(cube, cap, budget, have) {
  let best = cap, bestMoves = null, nodes = 0, aborted = false;
  const tw0 = twistOf(cube.co), fl0 = flipOf(cube.eo), sl0 = sliceOf(cube.ep);
  const lb1 = Math.max(pruneTwist[tw0 * 495 + sl0], pruneFlip[fl0 * 495 + sl0]);
  const stack1 = new Array(24), stack2 = new Array(24);
  let foundDepth2 = 0, leafStart = 0, leafAborted = false;
  const LEAF_CAP = 6000;

  function dfs2(cp, ep, sp, depth, bound, prevFace) {
    const entry = meet.get((cp * 40320 + ep) * 24 + sp);
    if (entry !== undefined) {
      const solDepth = entry % 8;
      if (solDepth > bound - depth) return false;
      let pack = (entry - solDepth) / 8;
      for (let i = 0; i < solDepth; i++) { stack2[depth + i] = pack % 18; pack = (pack / 18) | 0; }
      foundDepth2 = depth + solDepth;
      return true;
    }
    if (depth === bound) return false;
    const a = pruneCorner[cp * 24 + sp], b = pruneEdge[ep * 24 + sp];
    if ((a > b ? a : b) > bound - depth) return false;
    if (++nodes > budget && (have || bestMoves)) { aborted = true; return false; }
    if (nodes - leafStart > LEAF_CAP && (have || bestMoves)) { leafAborted = true; return false; }
    for (const m of PHASE2_ALLOWED[prevFace]) {
      stack2[depth] = m;
      if (dfs2(cornerMove[cp * 18 + m], udEdgeMove[ep * 18 + m], slicePermMove[sp * 18 + m], depth + 1, bound, (m / 3) | 0)) return true;
      if (aborted || leafAborted) return false;
    }
    return false;
  }

  // Scratch cubie buffers for applying a phase-1 prefix at a leaf.
  const bufCp = [new Array(8), new Array(8)], bufEp = [new Array(12), new Array(12)];
  function leaf(d1) {
    let cpA = cube.cp, epA = cube.ep, flip = 0;
    for (let k = 0; k < d1; k++) {
      const mv = MOVE[stack1[k]];
      const cpB = bufCp[flip], epB = bufEp[flip]; flip ^= 1;
      for (let i = 0; i < 8; i++) cpB[i] = cpA[mv.cp[i]];
      for (let i = 0; i < 12; i++) epB[i] = epA[mv.ep[i]];
      cpA = cpB; epA = epB;
    }
    const cp = cornerPermOf(cpA), ep = udEdgePermOf(epA), sp = slicePermOf(epA);
    const lb2 = Math.max(pruneCorner[cp * 24 + sp], pruneEdge[ep * 24 + sp]);
    const prevFace = d1 ? (stack1[d1 - 1] / 3) | 0 : 6;
    // Bounded DFS at the shrinking limit: any solution found improves the
    // total, then the same leaf is retried under the tighter limit. A leaf
    // whose phase-2 proof runs past LEAF_CAP nodes is abandoned instead:
    // scanning more phase-1 entries beats proving one entry barren.
    while (lb2 <= best - 1 - d1) {
      leafStart = nodes; leafAborted = false;
      if (!dfs2(cp, ep, sp, 0, best - 1 - d1, prevFace)) return;
      best = d1 + foundDepth2;
      bestMoves = stack1.slice(0, d1).concat(stack2.slice(0, foundDepth2));
      if (aborted || best <= 14) return;
    }
  }

  function dfs1(tw, fl, sl, cp, depth, bound, prevFace) {
    if (depth === bound) {
      if (tw === 0 && fl === 0 && sl === 0) leaf(bound);
      return;
    }
    const a = pruneTwist[tw * 495 + sl], b = pruneFlip[fl * 495 + sl];
    const h = a > b ? a : b;
    if (h > bound - depth) return;
    // Total-length bound: even solving the corners alone from here must
    // fit inside a solution shorter than the best in hand.
    if (depth + pruneCornerPerm[cp] >= best) return;
    if (++nodes > budget && (have || bestMoves)) { aborted = true; return; }
    for (const m of PHASE1_ALLOWED[prevFace]) {
      stack1[depth] = m;
      dfs1(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], cornerMove[cp * 18 + m], depth + 1, bound, (m / 3) | 0);
      if (aborted || best <= 14) return;
    }
  }

  for (let d1 = lb1; d1 < best && best > 14 && !aborted; d1++) dfs1(tw0, fl0, sl0, cornerPermOf(cube.cp), 0, d1, 6);
  return bestMoves;
}

// The inverse cube: solving it and reversing the moves solves the original.
function inverse(cube) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[cube.cp[i]] = i; co[cube.cp[i]] = (3 - cube.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[cube.ep[i]] = i; eo[cube.ep[i]] = cube.eo[i]; }
  return { cp, co, ep, eo };
}
const invertMoves = (moves) => moves.slice().reverse().map((m) => ((m / 3) | 0) * 3 + (2 - (m % 3)));

// Re-view the cube with a different pair of faces as up/down: rotate every
// sticker by `rot` (a rotation of direction vectors) and rename colours by
// the same rotation, so centres stay standard. A solution move of face f
// in the rotated view is the move of the original face whose normal
// rotates to f's normal.
function rotatedView(facelets, rot) {
  const out = new Array(54);
  const faceOf = (v) => NORMAL.findIndex((n) => n[0] === v[0] && n[1] === v[1] && n[2] === v[2]);
  for (let i = 0; i < 54; i++) {
    const dest = faceletAt.get(rot(stickerPos[i]).join(',') + '|' + rot(stickerNormal[i]).join(','));
    out[dest] = FACES[faceOf(rot(NORMAL[FACES.indexOf(facelets[i])]))];
  }
  const unmapFace = [0, 1, 2, 3, 4, 5].map((f) => [0, 1, 2, 3, 4, 5].find((g) => faceOf(rot(NORMAL[g])) === f));
  return {
    facelets: out.join(''),
    unmap: (moves) => moves.map((m) => unmapFace[(m / 3) | 0] * 3 + (m % 3)),
  };
}
// The two rotations that bring another axis to up/down: about F (U->R) and
// about R (U->F).
const ROTATIONS = [
  (v) => [v[1], -v[0], v[2]],
  (v) => [v[0], -v[2], v[1]],
];

// Node budgets per view. Deterministic work, never the clock: the whole
// set of ten cubes must fit the 60-second wall on a slower machine too.
const FIRST_BUDGET = 800000;
const VIEW_BUDGET = 350000;

function solve(facelets) {
  const views = [{ facelets, unmap: (m) => m }];
  for (const rot of ROTATIONS) views.push(rotatedView(facelets, rot));
  let best = null;
  for (let v = 0; v < views.length && (!best || best.length > 14); v++) {
    const cube = parseCube(views[v].facelets);
    for (const inv of [false, true]) {
      if (best && best.length <= 14) break;
      const budget = v === 0 && !inv ? FIRST_BUDGET : VIEW_BUDGET;
      const found = hunt(inv ? inverse(cube) : cube, best ? best.length : 23, budget, !!best);
      if (found) {
        const cand = views[v].unmap(inv ? invertMoves(found) : found);
        if (!best || cand.length < best.length) best = cand;
      }
    }
  }
  return best || [];
}

// -------------------------------------------------------------------- main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solve(facelets);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'),
    moves.map((m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3]).join(' ') + '\n');
}
